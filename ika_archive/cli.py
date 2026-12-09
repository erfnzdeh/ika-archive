"""Command line entry point: ``python -m ika_archive <command>``."""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from .store import Archive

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
    stats = commands.add_parser("stats", help="write the delay statistics: facts.json, summary.json, live.json")
    stats.add_argument("--out", type=Path, help="the output directory (default: stats/ in the archive)")

    args = parser.parse_args(argv)
    archive = Archive(args.root)
    return {
        "poll": _poll,
        "aggregate": _aggregate,
        "artifacts": _artifacts,
        "verify": _verify,
        "stats": _stats,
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
            print(f"{timestamp(moment)} reading failed: {error}", file=sys.stderr, flush=True)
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


def _stats(archive: Archive, args: argparse.Namespace) -> int:
    from .stats import write_data

    for path in write_data(archive, args.out or archive.root / "stats"):
        print(f"wrote {path} ({path.stat().st_size:,} bytes)")
    return 0
