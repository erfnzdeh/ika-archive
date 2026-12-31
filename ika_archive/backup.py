"""Copies of the archive outside GitHub: Zenodo, the Internet Archive and Software Heritage.

GitHub is the only place the archive lives, and the board it records cannot be read back in time,
so ``backup.yml`` sends copies elsewhere on a schedule:

- ``snapshot`` writes the files to send into one directory: the repository as a zip, a git bundle
  with the full history, the release files, ``SHA256SUMS`` and ``snapshot.json`` (date, commit,
  file sizes and hashes). The upload commands read that directory.
- ``zenodo`` publishes the snapshot as a new version of one Zenodo record, so every version shares
  one concept DOI. With ``--create`` it makes the first version from ``.zenodo.json`` instead.
- ``internet-archive`` uploads the snapshot as its own archive.org item, ``{prefix}-{YYYYMMDD}``,
  and asks the Wayback Machine to save the dashboard and the data branch files.
- ``software-heritage`` asks Software Heritage to crawl the repository now ("Save Code Now").

Only the standard library is used. Credentials come from the environment; a target without them is
skipped with a warning, so forks and partly configured repositories still pass.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .build import artifacts
from .store import TEHRAN, Archive

REPOSITORY_URL = "https://github.com/erfnzdeh/ika-archive"
DASHBOARD_URL = "https://airpor.ir/"
DATA_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/"
MANIFEST = "snapshot.json"
CHECKSUMS = "SHA256SUMS"
ZIP_NAME = "ika-archive.zip"
BUNDLE_NAME = "ika-archive.bundle"

ZENODO_URL = "https://zenodo.org"
IA_S3_URL = "https://s3.us.archive.org"
IA_ITEM_PREFIX = "ika-flight-board-archive"
IA_COLLECTION = "opensource_media"
WAYBACK_SAVE_URL = "https://web.archive.org/save"
SWH_URL = "https://archive.softwareheritage.org"

USER_AGENT = "ika-archive-backup/1.0"
TIMEOUT = 300.0


class BackupError(Exception):
    """A backup service refused a request or could not be reached."""


@dataclass
class Snapshot:
    directory: Path
    date: str  # YYYY-MM-DD in Tehran
    commit: str
    files: list[str]  # names inside directory, in upload order

    @property
    def paths(self) -> list[Path]:
        return [self.directory / name for name in self.files]


# --- snapshot ----------------------------------------------------------------------------------


def make_snapshot(archive: Archive, out: Path, now: datetime | None = None) -> Snapshot:
    """Write the snapshot files into ``out`` (emptied first) and return what was written."""
    root = archive.root
    out.mkdir(parents=True, exist_ok=True)
    for old in out.iterdir():
        if old.is_file():
            old.unlink()

    commit = _git(root, "rev-parse", "HEAD").strip()
    _git(root, "archive", "--format=zip", "--prefix=ika-archive/", "-o", str(out / ZIP_NAME), "HEAD")
    # HEAD lets `git clone ika-archive.bundle` check out main; the branches and tags carry the rest.
    _git(root, "bundle", "create", str(out / BUNDLE_NAME), "HEAD", "--branches", "--tags")
    names = [ZIP_NAME, BUNDLE_NAME] + [path.name for path in artifacts(archive, out)]

    sums = {name: _sha256(out / name) for name in names}
    (out / CHECKSUMS).write_text("".join(f"{sums[name]}  {name}\n" for name in names), encoding="utf-8")
    day = (now or datetime.now(timezone.utc)).astimezone(TEHRAN).date().isoformat()
    manifest = {
        "date": day,
        "commit": commit,
        "files": {name: {"size": (out / name).stat().st_size, "sha256": sums[name]} for name in names},
    }
    (out / MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return Snapshot(out, day, commit, names + [CHECKSUMS, MANIFEST])


def load_snapshot(directory: Path) -> Snapshot:
    manifest = json.loads((directory / MANIFEST).read_text(encoding="utf-8"))
    files = list(manifest["files"]) + [CHECKSUMS, MANIFEST]
    missing = [name for name in files if not (directory / name).is_file()]
    if missing:
        raise BackupError(f"snapshot in {directory} is missing {', '.join(missing)}")
    return Snapshot(directory, manifest["date"], manifest["commit"], files)


def _git(root: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True, text=True).stdout


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


# --- HTTP --------------------------------------------------------------------------------------


def request(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    data: bytes | Path | None = None,
    json_body: Any = None,
    retries: int = 0,
) -> tuple[int, bytes]:
    """Send one request and return (status, body). Raises BackupError on an HTTP error.

    ``data`` may be a file, which is streamed. ``retries`` repeats the request after a 429 or 5xx
    answer or a network error; only pass it for requests that are safe to repeat.
    """
    headers = {"User-Agent": USER_AGENT, **(headers or {})}
    if json_body is not None:
        data = json.dumps(json_body).encode()
        headers.setdefault("Content-Type", "application/json")
    for attempt in range(retries + 1):
        body: Any = data
        if isinstance(data, Path):
            headers["Content-Length"] = str(data.stat().st_size)
            body = data.open("rb")
        try:
            req = urllib.request.Request(url, data=body, headers=headers, method=method)
            with urllib.request.urlopen(req, timeout=TIMEOUT) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            text = error.read().decode("utf-8", "replace")[:2000]
            if attempt < retries and (error.code == 429 or error.code >= 500):
                time.sleep(10 * (attempt + 1))
                continue
            raise BackupError(f"{method} {_redact(url)}: HTTP {error.code}: {text}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if attempt < retries:
                time.sleep(10 * (attempt + 1))
                continue
            raise BackupError(f"{method} {_redact(url)}: {error}") from None
        finally:
            if hasattr(body, "close"):
                body.close()
    raise AssertionError("unreachable")


def _redact(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit(parts._replace(query=""))


def _json(response: tuple[int, bytes]) -> Any:
    return json.loads(response[1] or b"null")


# --- Zenodo ------------------------------------------------------------------------------------


def zenodo(
    snapshot: Snapshot,
    *,
    token: str,
    deposition_id: str | None,
    metadata_path: Path,
    base_url: str = ZENODO_URL,
    create: bool = False,
) -> dict[str, Any]:
    """Publish the snapshot on Zenodo and return the published deposition.

    With ``deposition_id`` (any version of the record) it publishes a new version of the latest
    one. With ``create`` and no id it publishes a new record. The metadata comes from ``metadata_path``
    in both cases, so a correction there reaches the next version.
    """
    base_url = base_url.rstrip("/")
    auth = {"Authorization": f"Bearer {token}"}

    if deposition_id:
        latest = _json(request("GET", f"{base_url}/api/records/{deposition_id}/versions/latest", headers=auth))
        made = _json(request("POST", f"{base_url}/api/deposit/depositions/{latest['id']}/actions/newversion", headers=auth))
        draft_url = made["links"]["latest_draft"]
        draft = _json(request("GET", draft_url, headers=auth))
        # A new version starts with the files of the previous one.
        for file in draft.get("files") or []:
            file_url = (file.get("links") or {}).get("self") or f"{draft_url}/files/{file['id']}"
            request("DELETE", file_url, headers=auth, retries=2)
        metadata = {**draft["metadata"], **json.loads(metadata_path.read_text(encoding="utf-8"))}
        metadata.pop("doi", None)  # the previous version's; Zenodo mints the new one
    elif create:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        draft = _json(request("POST", f"{base_url}/api/deposit/depositions", headers=auth, json_body={}))
        draft_url = draft["links"]["self"]
    else:
        raise BackupError("no Zenodo record: set ZENODO_DEPOSITION_ID, or pass --create to make the first version")

    bucket = draft["links"]["bucket"]
    for path in snapshot.paths:
        name = urllib.parse.quote(path.name)
        request("PUT", f"{bucket}/{name}", headers={**auth, "Content-Type": "application/octet-stream"}, data=path, retries=2)

    metadata["version"] = snapshot.date
    metadata["publication_date"] = snapshot.date
    request("PUT", draft_url, headers=auth, json_body={"metadata": metadata})
    return _json(request("POST", f"{draft_url}/actions/publish", headers=auth))


# --- Internet Archive --------------------------------------------------------------------------


def internet_archive(
    snapshot: Snapshot,
    *,
    access_key: str,
    secret_key: str,
    repository_url: str = REPOSITORY_URL,
    prefix: str = IA_ITEM_PREFIX,
    collection: str = IA_COLLECTION,
) -> str:
    """Upload the snapshot as the item ``{prefix}-{YYYYMMDD}`` and return its identifier."""
    identifier = f"{prefix}-{snapshot.date.replace('-', '')}"
    headers = {
        "Authorization": f"LOW {access_key}:{secret_key}",
        "x-amz-auto-make-bucket": "1",
        "x-archive-queue-derive": "0",
        **ia_metadata_headers(snapshot, repository_url, collection),
    }
    for path in snapshot.paths:
        url = f"{IA_S3_URL}/{identifier}/{urllib.parse.quote(path.name)}"
        request("PUT", url, headers={**headers, "x-archive-size-hint": str(path.stat().st_size)}, data=path, retries=3)
    return identifier


def ia_metadata_headers(snapshot: Snapshot, repository_url: str, collection: str) -> dict[str, str]:
    metadata: list[tuple[str, str]] = [
        ("mediatype", "data"),
        ("collection", collection),
        ("title", f"IKA Flight Board Archive, snapshot of {snapshot.date}"),
        (
            "description",
            (
                "Every reading of the flight board of Imam Khomeini International Airport (IKA, OIIE), Tehran, as "
                f"published on ikac.ir, archived by {repository_url}. ika-archive.zip is the repository at commit "
                f"{snapshot.commit}; ika-archive.bundle is a git bundle with its full history (git clone "
                "ika-archive.bundle); the CSV and JSON files are the release files of that day. The flight data is "
                "published by Imam Khomeini Airport City Company (IKAC). The compilation is licensed under CC BY 4.0, "
                "except the aircraft data, which has the terms of its sources (see LICENSE-DATA.md in the zip)."
            ),
        ),
        ("date", snapshot.date),
        ("source", repository_url),
        ("licenseurl", DATA_LICENSE_URL),
        ("subject", "flights"),
        ("subject", "aviation"),
        ("subject", "airport"),
        ("subject", "Tehran"),
        ("subject", "IKA"),
        ("subject", "OIIE"),
    ]
    totals = {key: sum(1 for k, _ in metadata if k == key) for key, _ in metadata}
    seen: dict[str, int] = {}
    headers: dict[str, str] = {}
    for key, value in metadata:
        seen[key] = seen.get(key, 0) + 1
        # A repeated key is numbered: x-archive-meta01-subject, x-archive-meta02-subject, ...
        name = f"x-archive-meta{seen[key]:02d}-{key}" if totals[key] > 1 else f"x-archive-meta-{key}"
        headers[name] = value if value.isascii() else f"uri({urllib.parse.quote(value)})"
    return headers


def wayback_urls(repository_url: str, dashboard_url: str = DASHBOARD_URL) -> list[str]:
    """The public pages worth a Wayback capture: the dashboard and the data branch files."""
    owner, name = urllib.parse.urlsplit(repository_url).path.strip("/").split("/")[:2]
    raw = f"https://raw.githubusercontent.com/{owner}/{name}/data"
    return [
        dashboard_url,
        repository_url,
        f"{raw}/flights.csv",
        f"{raw}/changes.csv",
        f"{raw}/aircraft.csv",
        f"{raw}/gregorian_all.min.json",
        f"{raw}/jalali_all.min.json",
    ]


def wayback_save(url: str, *, access_key: str, secret_key: str) -> dict[str, Any]:
    """Ask the Wayback Machine to capture ``url`` (Save Page Now). Returns its answer."""
    response = request(
        "POST",
        WAYBACK_SAVE_URL,
        headers={
            "Accept": "application/json",
            "Authorization": f"LOW {access_key}:{secret_key}",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        data=urllib.parse.urlencode({"url": url, "skip_first_archive": "1"}).encode(),
        retries=2,
    )
    return _json(response)


# --- Software Heritage -------------------------------------------------------------------------


def software_heritage(repository_url: str, *, token: str | None = None, base_url: str = SWH_URL) -> dict[str, Any]:
    """Ask Software Heritage to archive the repository now. Returns the save request."""
    origin = urllib.parse.quote(repository_url, safe=":/")
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return _json(request("POST", f"{base_url.rstrip('/')}/api/1/origin/save/git/url/{origin}/", headers=headers, retries=2))


def env(name: str) -> str | None:
    """An environment variable, or None when it is unset or empty (GitHub passes unset secrets as '')."""
    return os.environ.get(name) or None
