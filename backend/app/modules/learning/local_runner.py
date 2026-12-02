"""Built-in code runner for single-service deploys without Judge0 (for example Render's free tier).

Same contract as the Judge0 calls in code.py: dispatch returns one token per test case, poll returns a
Judge0-shaped payload ({"status": {"description": ...}, "stdout", "stderr", "compile_output", "time"}).

Isolation (honest summary, also in docs/DEPLOY_RENDER.md):
  * the program runs as an unprivileged user (nobody), never as the app's user, so it cannot read the app's
    environment (database password, keys) through /proc, and it gets a fresh private directory;
  * CPU time, wall time, memory, output size, open files and process count are limited per run;
  * the environment is emptied (no app variables are passed);
  * outbound network is blocked only where the platform lets us create a network namespace; `network_isolated()`
    reports which, and the app shows it. Judge0 remains the recommended runner for production.
The runner refuses to start unless the app runs as root (needed to drop to the unprivileged user).
"""
from __future__ import annotations

import asyncio
import os
import resource
import shutil
import tempfile
import time
import uuid
from collections import OrderedDict

SANDBOX_UID = 65534          # nobody
SANDBOX_GID = 65534
MAX_OUTPUT = 64 * 1024
MAX_RESULTS = 2000           # finished results kept in memory for polling
COMPILE_SECONDS = 40

_results: "OrderedDict[str, dict]" = OrderedDict()
_tasks: set[asyncio.Task] = set()
_running: set[str] = set()     # job ids queued or running
_lock: asyncio.Lock | None = None
_net_isolation: bool | None = None

LANGS = {
    "python": {"file": "main.py", "compile": None, "run": ["python3", "-I", "main.py"]},
    "cpp": {"file": "main.cpp", "compile": ["g++", "-O2", "-std=c++17", "-pipe", "-o", "prog", "main.cpp"], "run": ["./prog"]},
    "java": {"file": "Main.java", "compile": ["javac", "-J-Xmx256m", "-nowarn", "Main.java"],
             "run": ["java", "-Xshare:auto", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1", "-Xss16m", "-cp", ".", "Main"]},
}
CLEAN_ENV = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"}


def available() -> bool:
    """Root is required to run user code as a different, unprivileged user."""
    return hasattr(os, "geteuid") and os.geteuid() == 0


def supports(language: str) -> bool:
    spec = LANGS.get(language)
    if not spec:
        return False
    tools = [spec["run"][0]] + ([spec["compile"][0]] if spec["compile"] else [])
    return all(t.startswith("./") or shutil.which(t) for t in tools)


def network_isolated() -> bool:
    """True when each run gets its own empty network namespace (no outbound network)."""
    global _net_isolation
    if _net_isolation is None:
        _net_isolation = False
        if available() and hasattr(os, "unshare"):
            try:
                pid = os.fork()
                if pid == 0:
                    try:
                        os.unshare(os.CLONE_NEWNET)
                        os._exit(0)
                    except BaseException:
                        os._exit(1)
                _, status = os.waitpid(pid, 0)
                _net_isolation = os.waitstatus_to_exitcode(status) == 0
            except OSError:
                _net_isolation = False
    return _net_isolation


def _limits(cpu_seconds: int, memory_bytes: int | None, nproc: int):
    isolate = network_isolated()

    def apply():
        os.setsid()
        if isolate:
            os.unshare(os.CLONE_NEWNET)
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
        if memory_bytes:
            resource.setrlimit(resource.RLIMIT_AS, (memory_bytes, memory_bytes))
        resource.setrlimit(resource.RLIMIT_FSIZE, (4 * 1024 * 1024, 4 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        resource.setrlimit(resource.RLIMIT_NPROC, (nproc, nproc))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.setgroups([])
        os.setgid(SANDBOX_GID)
        os.setuid(SANDBOX_UID)
    return apply


async def _exec(argv: list[str], cwd: str, stdin: str, *, cpu: int, wall: float, memory: int | None, nproc: int) -> dict:
    started = time.monotonic()
    proc = await asyncio.create_subprocess_exec(
        *argv, cwd=cwd, env={**CLEAN_ENV, "HOME": cwd, "TMPDIR": cwd},
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        preexec_fn=_limits(cpu, memory, nproc))
    timed_out = False
    try:
        out, errb = await asyncio.wait_for(proc.communicate(stdin.encode()), timeout=wall)
    except asyncio.TimeoutError:
        timed_out = True
        try:
            os.killpg(proc.pid, 9)
        except ProcessLookupError:
            pass
        out, errb = await proc.communicate()
    elapsed = time.monotonic() - started
    code = proc.returncode
    # SIGXCPU / SIGKILL after the CPU limit count as a time limit, like Judge0.
    if code in (-24, -9) and not timed_out and elapsed >= cpu * 0.5:
        timed_out = True
    return {"code": code, "timed_out": timed_out, "time": round(elapsed, 3),
            "stdout": out[:MAX_OUTPUT].decode("utf-8", "replace"), "stderr": errb[:MAX_OUTPUT].decode("utf-8", "replace")}


def _payload(description: str, **extra) -> dict:
    return {"status": {"description": description}, "stdout": None, "stderr": None, "compile_output": None,
            "time": None, "memory": None, **extra}


async def _run_job(tokens: list[str], language: str, source: str, cases: list[dict], cpu_limit: float, memory_kb: int):
    global _lock
    _lock = _lock or asyncio.Lock()
    spec = LANGS[language]
    work = tempfile.mkdtemp(prefix="vrun-")
    try:
        async with _lock:   # one job at a time: free instances have a fraction of a CPU
            os.chown(work, SANDBOX_UID, SANDBOX_GID)
            os.chmod(work, 0o700)
            path = os.path.join(work, spec["file"])
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(source)
            os.chown(path, SANDBOX_UID, SANDBOX_GID)
            if spec["compile"]:
                res = await _exec(spec["compile"], work, "", cpu=COMPILE_SECONDS, wall=COMPILE_SECONDS + 20,
                                  memory=None, nproc=256)
                if res["timed_out"] or res["code"] != 0:
                    message = (res["stderr"] or res["stdout"] or "Compilation failed.").replace(work + "/", "")
                    if res["timed_out"]:
                        message = "Compilation took too long."
                    for token in tokens:
                        _store(token, _payload("Compilation Error", compile_output=message[:4000]))
                    return
            cpu = max(1, int(cpu_limit + 0.999)) + (2 if language == "java" else 0)
            memory = memory_kb * 1024
            argv = list(spec["run"])
            if language == "java":
                argv.insert(1, f"-Xmx{max(32, memory_kb // 1024)}m")
            for token, case in zip(tokens, cases):
                res = await _exec(argv, work, case.get("stdin") or "", cpu=cpu, wall=cpu * 3 + 2,
                                  memory=None if language == "java" else memory + 64 * 1024 * 1024,
                                  nproc=64 if language == "java" else 16)
                if res["timed_out"]:
                    _store(token, _payload("Time Limit Exceeded", time=str(res["time"])))
                elif res["code"] != 0:
                    _store(token, _payload("Runtime Error (NZEC)", stdout=res["stdout"],
                                           stderr=(res["stderr"] or f"exit code {res['code']}")[:4000], time=str(res["time"])))
                else:
                    _store(token, _payload("Accepted", stdout=res["stdout"], time=str(res["time"])))
    except Exception:   # noqa: BLE001 - every case gets an answer; nothing about the host leaks to the learner
        for token in tokens:
            if token not in _results:
                _store(token, _payload("Internal Error", stderr="The code runner failed. Please try again."))
    finally:
        shutil.rmtree(work, ignore_errors=True)
        _running.discard(tokens[0].split(":")[1] if tokens else "")


def _store(token: str, payload: dict):
    _results[token] = payload
    while len(_results) > MAX_RESULTS:
        _results.popitem(last=False)


def dispatch(language: str, source: str, cases: list[dict], cpu_limit: float, memory_kb: int) -> list[str]:
    job = uuid.uuid4().hex
    tokens = [f"local:{job}:{i}" for i in range(len(cases))]
    _running.add(job)
    task = asyncio.get_running_loop().create_task(_run_job(tokens, language, source, cases, cpu_limit, memory_kb))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return tokens


def poll(token: str) -> dict:
    if token in _results:
        return _results[token]
    job = token.split(":")[1] if token.count(":") == 2 else ""
    if job in _running:
        return _payload("Processing")
    # The service restarted (or the result aged out) before the result was read: ask the learner to run again.
    return _payload("Internal Error", stderr="This run was interrupted. Please run it again.")
