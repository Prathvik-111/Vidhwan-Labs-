import asyncio

from scripts import backup


def test_backup_fails_closed_without_age_recipient(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv("OWNER_DATABASE_URL", "postgresql://owner:password@db.example/vidhwan")
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.delenv("BACKUP_AGE_RECIPIENT", raising=False)
    monkeypatch.setattr(backup.shutil, "which", lambda name: name)
    monkeypatch.setattr(
        backup.subprocess,
        "Popen",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("must not start an unencrypted dump")),
    )

    assert asyncio.run(backup.main()) == 1
    assert "age and BACKUP_AGE_RECIPIENT are required" in capsys.readouterr().out
    assert not list((tmp_path / "backups").iterdir())


def test_backup_streams_dump_directly_to_age(monkeypatch, tmp_path):
    monkeypatch.setenv("OWNER_DATABASE_URL", "postgresql://owner:password@db.example/vidhwan")
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setenv("BACKUP_AGE_RECIPIENT", "age1testrecipient")
    monkeypatch.setattr(backup.shutil, "which", lambda name: name)
    calls = []
    dump_stdout = []

    class FakePipe:
        def close(self):
            pass

    class FakeProcess:
        def __init__(self, command, **kwargs):
            calls.append((command, kwargs))
            self.returncode = 0
            self.stdout = FakePipe() if command[0] == "pg_dump" else None
            if self.stdout is not None:
                dump_stdout.append(self.stdout)
            if command[0] == "age":
                output = command[command.index("--output") + 1]
                with open(output, "wb") as stream:
                    stream.write(b"encrypted-backup")

        def wait(self):
            return self.returncode

    monkeypatch.setattr(backup.subprocess, "Popen", FakeProcess)

    assert asyncio.run(backup.main()) == 0
    dump_command, _ = calls[0]
    age_command, age_kwargs = calls[1]
    assert dump_command[0] == "pg_dump"
    assert "--file" not in dump_command
    assert age_command[:4] == ["age", "--encrypt", "--recipient", "age1testrecipient"]
    assert age_kwargs["stdin"] is dump_stdout[0]
    backups = list((tmp_path / "backups").glob("*.dump.age"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == b"encrypted-backup"
    assert not list((tmp_path / "backups").glob("*.partial"))
