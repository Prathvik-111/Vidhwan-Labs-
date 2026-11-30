import asyncio
from types import SimpleNamespace

from app import main


def test_readyz_only_depends_on_database(monkeypatch):
    async def database_is_up():
        return True

    monkeypatch.setattr(
        main,
        "get_settings",
        lambda: SimpleNamespace(
            env="development",
            cors_list=[],
            judge0_base_url="https://unavailable-judge0.example",
            metrics_enabled=True,
        ),
    )
    monkeypatch.setattr(main.db, "ping", database_is_up)
    app = main.create_app()
    readyz = next(route.endpoint for route in app.routes if getattr(route, "path", None) == "/readyz")

    assert asyncio.run(readyz()) == {"status": "ready"}
