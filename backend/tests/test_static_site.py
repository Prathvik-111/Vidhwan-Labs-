"""Single-service deploys: the API process can also serve the built website (STATIC_DIR)."""
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.main import create_app


def test_serves_the_site_without_shadowing_the_api(client, tmp_path, monkeypatch):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Vidhwan Labs</title>")
    (tmp_path / "assets" / "app-abc123.js").write_text("console.log(1)")
    (tmp_path / "sw.js").write_text("self.x=1")
    monkeypatch.setattr(get_settings(), "static_dir", str(tmp_path))
    # No lifespan here: the session `client` fixture owns the shared database pool (closing it would break other tests).
    c = TestClient(create_app())
    home = c.get("/")
    assert home.status_code == 200 and "Vidhwan Labs" in home.text
    assert "script-src 'self'" in home.headers["content-security-policy"] and home.headers["cache-control"] == "no-cache"
    deep = c.get("/app/admin/people")                      # client-side route -> index.html
    assert deep.status_code == 200 and "Vidhwan Labs" in deep.text
    asset = c.get("/assets/app-abc123.js")
    assert asset.status_code == 200 and "immutable" in asset.headers["cache-control"]
    assert c.get("/sw.js").headers["cache-control"] == "no-cache"
    assert c.get("/../../etc/passwd").text.startswith("<!doctype html>")    # never escapes the folder
    assert c.get("/healthz").json() == {"status": "ok"}
    assert c.head("/").status_code == 200   # platform health probes use HEAD
    api = c.get("/api/v1/does-not-exist")
    assert api.status_code == 404 and api.json()["error"]["code"] == "NOT_FOUND"
    assert c.get("/api/v1/me").status_code == 401                            # API still answers, still JSON
    assert "default-src 'none'" in c.get("/healthz").headers["content-security-policy"]
