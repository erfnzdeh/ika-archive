import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import pytest

from ika_archive import backup
from ika_archive.cli import main
from ika_archive.source import parse_response
from ika_archive.store import Archive, observe

FIXTURES = Path(__file__).parent / "fixtures"


def git(root, *args):
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    en, fa = (parse_response((FIXTURES / f"board_{lang}.json").read_text(encoding="utf-8")) for lang in ("en", "fa"))
    observe(Archive(root), en, fa, datetime(2026, 12, 9, 12, tzinfo=timezone.utc))
    git(root, "init", "-q", "-b", "main")
    git(root, "add", ".")
    git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first")
    return root


@pytest.fixture
def snapshot(repo, tmp_path):
    return backup.make_snapshot(Archive(repo), tmp_path / "out", datetime(2026, 12, 9, 21, tzinfo=timezone.utc))


def test_snapshot_holds_the_repository_its_history_and_the_release_files(snapshot, repo, tmp_path):
    # 21:00 UTC is already the next day in Tehran.
    assert snapshot.date == "2026-12-10"
    assert snapshot.files[:2] == ["ika-archive.zip", "ika-archive.bundle"]
    assert {"flights.csv", "changes.csv", "gregorian_all.min.json", "SHA256SUMS", "snapshot.json"} <= set(snapshot.files)
    assert all(path.is_file() for path in snapshot.paths)

    manifest = json.loads((snapshot.directory / "snapshot.json").read_text())
    assert manifest["commit"] == snapshot.commit
    assert manifest["files"]["flights.csv"]["sha256"] in (snapshot.directory / "SHA256SUMS").read_text()

    clone = tmp_path / "clone"
    subprocess.run(["git", "clone", "-q", str(snapshot.directory / "ika-archive.bundle"), str(clone)], check=True)
    assert (clone / "gregorian" / "2026" / "12" / "09").is_file()

    loaded = backup.load_snapshot(snapshot.directory)
    assert (loaded.date, loaded.commit, loaded.files) == (snapshot.date, snapshot.commit, snapshot.files)


def test_load_snapshot_refuses_a_partial_directory(snapshot):
    (snapshot.directory / "flights.csv").unlink()
    with pytest.raises(backup.BackupError, match="flights.csv"):
        backup.load_snapshot(snapshot.directory)


class FakeServer:
    """Stands in for backup.request: records calls and answers from a table of (method, url prefix)."""

    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    def __call__(self, method, url, *, headers=None, data=None, json_body=None, retries=0):
        self.calls.append((method, url, headers or {}, data, json_body))
        for (m, prefix), answer in self.answers.items():
            if m == method and url.startswith(prefix):
                return 200, json.dumps(answer).encode()
        return 200, b""


def test_zenodo_publishes_a_new_version_of_the_latest_record(snapshot, monkeypatch, tmp_path):
    api = "https://zenodo.test/api"
    draft = f"{api}/deposit/depositions/30"
    server = FakeServer(
        {
            ("GET", f"{api}/records/10/versions/latest"): {"id": 20},
            ("POST", f"{api}/deposit/depositions/20/actions/newversion"): {"links": {"latest_draft": draft}},
            ("GET", draft): {
                "links": {"bucket": "https://zenodo.test/bucket/b"},
                "files": [{"id": "f1", "links": {"self": f"{draft}/files/f1"}}],
                "metadata": {"title": "IKA", "license": "mit", "doi": "10.5281/zenodo.20", "version": "2026-11-01"},
            },
            ("POST", f"{draft}/actions/publish"): {"id": 30, "doi": "10.5281/zenodo.30"},
        }
    )
    monkeypatch.setattr(backup, "request", server)
    # What the file says wins over the previous version, so a corrected license reaches the record.
    (tmp_path / "zenodo.json").write_text(json.dumps({"license": "cc-by-4.0"}))

    record = backup.zenodo(
        snapshot, token="tok", deposition_id="10", metadata_path=tmp_path / "zenodo.json", base_url="https://zenodo.test"
    )

    assert record["doi"] == "10.5281/zenodo.30"
    assert ("DELETE", f"{draft}/files/f1") in [(m, u) for m, u, *_ in server.calls]
    uploads = [u for m, u, *_ in server.calls if m == "PUT" and "/bucket/" in u]
    assert uploads == [f"https://zenodo.test/bucket/b/{name}" for name in snapshot.files]
    (metadata_put,) = [body for m, u, _, _, body in server.calls if m == "PUT" and u == draft]
    assert metadata_put == {
        "metadata": {
            "title": "IKA", "license": "cc-by-4.0", "version": "2026-12-10", "publication_date": "2026-12-10"
        }
    }  # fmt: skip
    assert all(h["Authorization"] == "Bearer tok" for _, _, h, _, _ in server.calls)


def test_zenodo_needs_a_record_or_create(snapshot, tmp_path):
    with pytest.raises(backup.BackupError, match="ZENODO_DEPOSITION_ID"):
        backup.zenodo(snapshot, token="tok", deposition_id=None, metadata_path=tmp_path / "x")


def test_the_zenodo_metadata_file_is_valid():
    metadata = json.loads((Path(__file__).parent.parent / ".zenodo.json").read_text(encoding="utf-8"))
    assert {"upload_type", "title", "creators", "description", "license"} <= set(metadata)
    assert "\u2014" not in json.dumps(metadata, ensure_ascii=False)


def test_internet_archive_uploads_one_item_per_snapshot(snapshot, monkeypatch):
    server = FakeServer({})
    monkeypatch.setattr(backup, "request", server)

    identifier = backup.internet_archive(snapshot, access_key="a", secret_key="s", prefix="ika-test")

    assert identifier == "ika-test-20261210"
    assert [u for _, u, *_ in server.calls] == [f"{backup.IA_S3_URL}/ika-test-20261210/{n}" for n in snapshot.files]
    headers = server.calls[0][2]
    assert headers["Authorization"] == "LOW a:s"
    assert headers["x-archive-meta-mediatype"] == "data"
    assert headers["x-archive-meta01-subject"] == "flights" and "x-archive-meta-subject" not in headers
    assert all(value.isascii() for value in headers.values())


def test_wayback_urls():
    urls = backup.wayback_urls("https://github.com/Owner/repo", "https://example.org/")
    assert urls[0] == "https://example.org/"
    assert backup.wayback_urls("https://github.com/Owner/repo")[0] == backup.DASHBOARD_URL
    assert "https://raw.githubusercontent.com/Owner/repo/data/flights.csv" in urls


def test_software_heritage(monkeypatch):
    server = FakeServer({("POST", backup.SWH_URL): {"id": 7, "save_request_status": "accepted"}})
    monkeypatch.setattr(backup, "request", server)
    assert backup.software_heritage("https://github.com/o/r", token="t")["save_request_status"] == "accepted"
    _, url, headers, _, _ = server.calls[0]
    assert url == f"{backup.SWH_URL}/api/1/origin/save/git/url/https://github.com/o/r/"
    assert headers["Authorization"] == "Bearer t"


@pytest.mark.parametrize("target", ["zenodo", "internet-archive"])
def test_targets_without_credentials_are_skipped(target, snapshot, monkeypatch, capsys):
    for name in ("ZENODO_TOKEN", "ZENODO_DEPOSITION_ID", "IA_ACCESS_KEY", "IA_SECRET_KEY"):
        monkeypatch.setenv(name, "")  # how GitHub passes a secret that is not set
    assert main(["backup", target, "--dir", str(snapshot.directory)]) == 0
    assert "::warning::" in capsys.readouterr().out
