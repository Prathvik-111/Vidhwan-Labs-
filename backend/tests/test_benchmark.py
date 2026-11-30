import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from scripts import benchmark_readiness


@pytest.fixture
def local_server():
    seen_requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            seen_requests.append(
                (self.path, self.headers.get("Authorization"), self.headers.get("X-Tenant-Id"))
            )
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"status":"ready"}')

        def log_message(self, format, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", seen_requests
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def test_local_endpoint_url_rejects_non_local_target():
    with pytest.raises(ValueError, match="localhost or a loopback IP"):
        benchmark_readiness.local_endpoint_url("http://example.com", "/readyz")


def test_packs_scenario_uses_tenant_auth_without_printing_token(
    local_server, monkeypatch, capsys
):
    base_url, seen_requests = local_server
    token = "test-token-not-for-output"
    tenant_id = "test-tenant-id"
    monkeypatch.setenv("BENCHMARK_BEARER_TOKEN", token)
    monkeypatch.setenv("BENCHMARK_TENANT_ID", tenant_id)
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "benchmark_readiness.py",
            "--base-url",
            base_url,
            "--scenario",
            "packs",
            "--requests",
            "3",
            "--concurrency",
            "2",
        ],
    )

    assert benchmark_readiness.main() == 0

    output = capsys.readouterr().out
    report = json.loads(output)
    assert report["scenario"] == "packs"
    assert report["failures"] == 0
    assert token not in output
    assert seen_requests == [
        ("/api/v1/packs", f"Bearer {token}", tenant_id)
    ] * 3
