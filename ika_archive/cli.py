"""Command line entry point: ``python -m ika_archive <command>``."""

from __future__ import annotations

import argparse
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .store import TEHRAN, Archive

REPO_ROOT = Path(__file__).resolve().parent.parent


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m ika_archive", description="Maintain the archive of the IKA flight board from ikac.ir."
    )
    parser.add_argument("--root", type=Path, default=REPO_ROOT, help="the archive directory (default: this repository)")
    commands = parser.add_subparsers(dest="command", required=True)

    poll = commands.add_parser("poll", help="read the board and merge it into the day files")
    poll.add_argument("--count", type=_positive_int, default=1, help="how many times to read the board (default: 1)")
    poll.add_argument(
        "--interval", type=float, default=600.0, help="seconds from the start of one reading to the next (default: 600)"
    )
    poll.add_argument("--timeout", type=float, default=30.0, help="seconds to wait for ikac.ir (default: 30)")

    commands.add_parser("aggregate", help="rewrite the monthly `full` files")
    artifacts = commands.add_parser("artifacts", help="write the release files")
    artifacts.add_argument("--out", type=Path, help="the output directory (default: artifact/ in the archive)")
    commands.add_parser("verify", help="check that every day file is well-formed and both calendars agree")
    commands.add_parser("fresh", help="fail if the board was hardly read in the last hours")
    stats = commands.add_parser("stats", help="write the delay statistics: facts.json, summary.json, live.json")
    stats.add_argument("--out", type=Path, help="the output directory (default: stats/ in the archive)")

    aircraft = commands.add_parser("aircraft", help="look up which aircraft flew each flight in adsb.lol's history")
    aircraft.add_argument("--day", type=date.fromisoformat, help="read this UTC day, even if it was read before")
    aircraft.add_argument(
        "--limit", type=_positive_int, default=7, help="how many unread days to read at most, oldest first (default: 7)"
    )

    commands.add_parser("look", help="ask AirLabs which aircraft are in the air, if a flight just took off")

    flightradar24 = commands.add_parser(
        "flightradar24", help="ask Flightradar24 for the aircraft of flights that have none yet"
    )
    flightradar24.add_argument("--day", type=date.fromisoformat, help="ask about this day (default: the last three)")

    flightera = commands.add_parser("flightera", help="ask Flightera for the aircraft of flights that have none yet")
    flightera.add_argument("--day", type=date.fromisoformat, help="ask about this day (default: the last two)")

    backup = commands.add_parser("backup", help="copy the archive to Zenodo, the Internet Archive or Software Heritage")
    backup.add_argument(
        "target", choices=["snapshot", "zenodo", "internet-archive", "software-heritage"], help="what to do"
    )
    backup.add_argument("--dir", type=Path, help="the snapshot directory (default: backup/ in the archive)")
    backup.add_argument("--repository", help="the repository's public URL (default: the GitHub repository)")
    backup.add_argument("--create", action="store_true", help="zenodo: publish a new record from .zenodo.json")

    args = parser.parse_args(argv)
    archive = Archive(args.root)
    return {
        "poll": _poll,
        "aggregate": _aggregate,
        "artifacts": _artifacts,
        "verify": _verify,
        "fresh": _fresh,
        "stats": _stats,
        "aircraft": _aircraft,
        "look": _look,
        "flightradar24": _flightradar24,
        "flightera": _flightera,
        "backup": _backup,
    }[args.command](
        archive, args
    )


def _positive_int(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return value


def _poll(archive: Archive, args: argparse.Namespace) -> int:
    from .source import BoardError, LayoutError, fetch_board
    from .store import observe, timestamp

    succeeded = 0
    layout_broken = False
    for reading in range(args.count):
        started = time.monotonic()
        moment = datetime.now(timezone.utc)
        try:
            en = fetch_board("en", timeout=args.timeout)
            try:
                fa = fetch_board("fa", timeout=args.timeout)
            except BoardError as error:
                print(f"{timestamp(moment)} Persian board unavailable, keeping the stored names: {error}", file=sys.stderr)
                layout_broken |= isinstance(error, LayoutError)
                fa = None
            summary = observe(archive, en, fa, moment)
            print(f"{timestamp(moment)} {summary}", flush=True)
            succeeded += 1
        except BoardError as error:
            print(f"::error::{timestamp(moment)} reading failed: {error}", file=sys.stderr, flush=True)
            layout_broken |= isinstance(error, LayoutError)
        if reading + 1 < args.count:
            time.sleep(max(0.0, args.interval - (time.monotonic() - started)))

    print(f"{succeeded} of {args.count} readings succeeded")
    # A changed layout needs a code fix, so it fails the run even if other readings worked.
    return 0 if succeeded and not layout_broken else 1


def _aggregate(archive: Archive, args: argparse.Namespace) -> int:
    from .build import aggregate

    for path in aggregate(archive):
        print(f"wrote {path.relative_to(archive.root)}")
    return 0


def _artifacts(archive: Archive, args: argparse.Namespace) -> int:
    from .build import artifacts

    for path in artifacts(archive, args.out or archive.root / "artifact"):
        print(f"wrote {path} ({path.stat().st_size:,} bytes)")
    return 0


def _verify(archive: Archive, args: argparse.Namespace) -> int:
    from .verify import verify

    report = verify(archive)
    for warning in report.warnings:
        print(f"warning: {warning}")
    for error in report.errors:
        print(f"error: {error}", file=sys.stderr)
    print(
        f"{report.days} days, {report.flights} flights, {report.readings} readings, "
        f"{len(report.errors)} errors, {len(report.warnings)} warnings"
    )
    return 0 if report.ok else 1


def _fresh(archive: Archive, args: argparse.Namespace) -> int:
    from .freshness import WINDOW, is_fresh, recent_readings

    made, expected = recent_readings(archive, datetime.now(TEHRAN))
    last = archive.last_reading()
    hours = WINDOW.total_seconds() / 3600
    text = f"{made} of {expected} readings in the last {hours:g} hours, the last one at {last['at'] if last else 'no time'}"
    if is_fresh(made, expected):
        print(text)
        return 0
    print(f"::error::{text}. Check the trigger of poll.yml, its token, and the runs of poll.yml.", file=sys.stderr)
    return 1


def _stats(archive: Archive, args: argparse.Namespace) -> int:
    from .stats import write_data

    for path in write_data(archive, args.out or archive.root / "stats"):
        print(f"wrote {path} ({path.stat().st_size:,} bytes)")
    return 0


def _aircraft(archive: Archive, args: argparse.Namespace) -> int:
    from .aircraft import AircraftError, pending_days, update
    from .sightings import match_sightings

    if new := match_sightings(archive, datetime.now(TEHRAN).date()):
        print(f"AirLabs: {new} flights newly matched", flush=True)
    today = datetime.now(timezone.utc).date()
    days = [args.day] if args.day else pending_days(archive, today)[: args.limit]
    failed = False
    for day in days:
        try:
            result = update(archive, day, today)
        except AircraftError as error:
            print(f"::error::aircraft of {day}: {error}", file=sys.stderr, flush=True)
            failed = True
            continue
        if result:
            print(result, flush=True)
        else:
            # A day is normally published a few hours after it ends; one that stays away is worth a look.
            late = "::warning::" if today - day > timedelta(days=3) else ""
            print(f"{late}adsb.lol has not published {day}", flush=True)
    if not days:
        print("every finished day was read already")
    return 1 if failed else 0


def _look(archive: Archive, args: argparse.Namespace) -> int:
    import os

    from .sightings import AirLabsError, look

    keys = [key for name in ("AIRLABS_KEY", "AIRLABS_KEY_2") if (key := os.environ.get(name))]
    if not keys:
        print("AIRLABS_KEY is not set, so AirLabs is not asked")
        return 0
    try:
        print(look(archive, keys, datetime.now(TEHRAN)))
    except AirLabsError as error:
        print(f"::warning::AirLabs: {error}", file=sys.stderr)
        return 1
    return 0


def _flightradar24(archive: Archive, args: argparse.Namespace) -> int:
    from .aircraft import finished_days
    from .flightradar24 import DAYS, Flightradar24Error, ask

    try:
        print(f"Flightradar24: {ask(archive, [args.day] if args.day else finished_days(datetime.now(TEHRAN), DAYS))}")
    except Flightradar24Error as error:
        print(f"::warning::Flightradar24: {error}", file=sys.stderr)
        return 1
    return 0


def _flightera(archive: Archive, args: argparse.Namespace) -> int:
    import os

    from .aircraft import finished_days
    from .flightera import DAYS, FlighteraError, ask

    key = os.environ.get("FLIGHTERA_KEY")
    if not key:
        print("FLIGHTERA_KEY is not set, so Flightera is not asked")
        return 0
    try:
        for day in [args.day] if args.day else finished_days(datetime.now(TEHRAN), DAYS):
            print(f"Flightera: {ask(archive, key, day)}", flush=True)
    except FlighteraError as error:
        print(f"::warning::Flightera: {error}", file=sys.stderr)
        return 1
    return 0


def _backup(archive: Archive, args: argparse.Namespace) -> int:
    import os

    from . import backup

    directory = args.dir or archive.root / "backup"
    repository = args.repository or backup.REPOSITORY_URL
    if not args.repository and os.environ.get("GITHUB_REPOSITORY"):
        repository = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{os.environ['GITHUB_REPOSITORY']}"

    def skip(reason: str) -> int:
        # A GitHub annotation, so a backup that never runs shows up on the run's summary page.
        print(f"::warning::{args.target} backup skipped: {reason}")
        return 0

    try:
        if args.target == "snapshot":
            snapshot = backup.make_snapshot(archive, directory)
            for path in snapshot.paths:
                print(f"wrote {path} ({path.stat().st_size:,} bytes)")
            return 0

        if args.target == "software-heritage":
            answer = backup.software_heritage(repository, token=backup.env("SWH_TOKEN"))
            print(
                f"Software Heritage save request {answer.get('id')} for {repository}: "
                f"{answer.get('save_request_status')}, task {answer.get('save_task_status')}"
            )
            return 0 if answer.get("save_request_status") != "rejected" else 1

        if args.target == "zenodo":
            token = backup.env("ZENODO_TOKEN")
            deposition = backup.env("ZENODO_DEPOSITION_ID")
            if not token:
                return skip("the ZENODO_TOKEN secret is not set")
            if not deposition and not args.create:
                return skip("the ZENODO_DEPOSITION_ID variable is not set (run once with --create to make the record)")
            snapshot = backup.load_snapshot(directory)
            record = backup.zenodo(
                snapshot,
                token=token,
                deposition_id=deposition,
                metadata_path=archive.root / ".zenodo.json",
                base_url=backup.env("ZENODO_URL") or backup.ZENODO_URL,
                create=args.create and not deposition,
            )
            links = record.get("links", {})
            print(f"published Zenodo version {snapshot.date}: {links.get('html') or links.get('record_html')}")
            print(f"DOI {record.get('doi')}, record {record.get('id')}, concept DOI {record.get('conceptdoi')}")
            if not deposition:
                print(f"::notice::Set the ZENODO_DEPOSITION_ID repository variable to {record.get('id')}")
            return 0

        if args.target == "internet-archive":
            access, secret = backup.env("IA_ACCESS_KEY"), backup.env("IA_SECRET_KEY")
            if not access or not secret:
                return skip("the IA_ACCESS_KEY and IA_SECRET_KEY secrets are not set")
            snapshot = backup.load_snapshot(directory)
            identifier = backup.internet_archive(
                snapshot,
                access_key=access,
                secret_key=secret,
                repository_url=repository,
                prefix=backup.env("IA_ITEM_PREFIX") or backup.IA_ITEM_PREFIX,
                collection=backup.env("IA_COLLECTION") or backup.IA_COLLECTION,
            )
            print(f"uploaded https://archive.org/details/{identifier}")
            # The Wayback captures are a bonus: one that fails does not fail the backup.
            for url in backup.wayback_urls(repository):
                try:
                    answer = backup.wayback_save(url, access_key=access, secret_key=secret)
                    print(f"Wayback Machine capture of {url}: {answer.get('job_id') or answer.get('message')}")
                except backup.BackupError as error:
                    print(f"::warning::Wayback Machine capture of {url} failed: {error}")
            return 0
    except backup.BackupError as error:
        print(f"::error::{args.target} backup failed: {error}", file=sys.stderr)
        return 1
    raise AssertionError(args.target)
