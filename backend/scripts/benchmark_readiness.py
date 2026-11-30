"""Bounded local readiness benchmark. Run only against a local deployment."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import ipaddress
import json
import math
import os
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def local_endpoint_url(base_url, endpoint):
    parsed = urlsplit(base_url)
    try:
        port = parsed.port
    except ValueError as error:
        raise ValueError("base URL has an invalid port") from error
    if (
        parsed.scheme != "http"
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or port == 0
    ):
        raise ValueError("base URL must be a plain local HTTP origin")

    host = parsed.hostname
    try:
        is_local = host == "localhost" or (host is not None and ipaddress.ip_address(host).is_loopback)
    except ValueError:
        is_local = False
    if not is_local:
        raise ValueError("benchmark target must be localhost or a loopback IP")
    return f"http://{parsed.netloc}{endpoint}"


def request_endpoint(url, timeout, headers):
    started = time.perf_counter()
    try:
        with urlopen(Request(url, headers=headers), timeout=timeout) as response:
            status = response.status
            response.read()
        return status, (time.perf_counter() - started) * 1000, None
    except HTTPError as error:
        return error.code, (time.perf_counter() - started) * 1000, "http_error"
    except (URLError, TimeoutError, OSError) as error:
        return None, (time.perf_counter() - started) * 1000, type(error).__name__


def percentile(values, percentile_value):
    ordered = sorted(values)
    return ordered[max(0, math.ceil(percentile_value * len(ordered)) - 1)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--scenario", choices=("readiness", "packs"), default="readiness")
    parser.add_argument("--requests", type=int, default=100)
    parser.add_argument("--concurrency", type=int, default=5)
    parser.add_argument("--timeout", type=float, default=5)
    args = parser.parse_args()

    if not 1 <= args.requests <= 300:
        parser.error("--requests must be between 1 and 300")
    if not 1 <= args.concurrency <= 10:
        parser.error("--concurrency must be between 1 and 10")
    if args.timeout <= 0:
        parser.error("--timeout must be positive")

    headers = {}
    endpoint = "/readyz"
    if args.scenario == "packs":
        token = os.environ.get("BENCHMARK_BEARER_TOKEN", "").strip()
        tenant_id = os.environ.get("BENCHMARK_TENANT_ID", "").strip()
        if not token or not tenant_id:
            parser.error("packs scenario requires BENCHMARK_BEARER_TOKEN and BENCHMARK_TENANT_ID")
        if any(ord(char) < 32 or ord(char) == 127 for char in token + tenant_id):
            parser.error("benchmark credentials must not contain control characters")
        endpoint = "/api/v1/packs"
        headers = {"Authorization": f"Bearer {token}", "X-Tenant-Id": tenant_id}

    try:
        url = local_endpoint_url(args.base_url, endpoint)
    except ValueError as error:
        parser.error(str(error))

    started = time.perf_counter()
    results = []
    with ThreadPoolExecutor(max_workers=args.concurrency) as executor:
        futures = [
            executor.submit(request_endpoint, url, args.timeout, headers)
            for _ in range(args.requests)
        ]
        for future in as_completed(futures):
            results.append(future.result())
    elapsed = time.perf_counter() - started

    latencies = [result[1] for result in results]
    failures = [result for result in results if result[2] is not None or not 200 <= result[0] < 300]
    report = {
        "scenario": args.scenario,
        "target": url,
        "requests": len(results),
        "concurrency": args.concurrency,
        "elapsed_seconds": round(elapsed, 3),
        "throughput_requests_per_second": round(len(results) / elapsed, 2),
        "latency_ms": {
            "p50": round(percentile(latencies, 0.50), 2),
            "p95": round(percentile(latencies, 0.95), 2),
            "max": round(max(latencies), 2),
        },
        "failures": len(failures),
        "failure_types": sorted({result[2] or f"http_{result[0]}" for result in failures}),
    }
    print(json.dumps(report, indent=2))
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
