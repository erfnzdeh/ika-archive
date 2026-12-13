"""Command line entry point: ``python -m dashboard <command>``."""

from __future__ import annotations

import argparse
from pathlib import Path

from ika_archive.store import Archive

REPO_ROOT = Path(__file__).resolve().parent.parent


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m dashboard", description="Build the IKA delay dashboard.")
    commands = parser.add_subparsers(dest="command", required=True)

    build = commands.add_parser("build", help="copy the static site and write its data files")
    build.add_argument("--root", type=Path, default=REPO_ROOT, help="the archive directory (default: this repository)")
    build.add_argument("--out", type=Path, default=REPO_ROOT / "_site", help="the output directory (default: _site/)")

    fake = commands.add_parser("fake", help="write a synthetic archive for trying the dashboard")
    fake.add_argument("root", type=Path, help="an empty directory outside this repository")
    fake.add_argument("--days", type=int, default=45, help="how many days to make up (default: 45)")
    fake.add_argument("--seed", type=int, default=1405, help="random seed (default: 1405)")

    args = parser.parse_args(argv)
    if args.command == "build":
        from .build import build_site

        written = build_site(Archive(args.root), args.out)
        # There is a feed per flight number, so those are only counted.
        feeds = [path for path in written if path.suffix == ".xml" and path.parent != args.out]
        for path in written:
            if path not in feeds:
                print(f"wrote {path} ({path.stat().st_size:,} bytes)")
        print(f"wrote {len(feeds)} feeds to {args.out / 'feeds'}")
        return 0

    from .fake_archive import generate

    if args.root.resolve() == REPO_ROOT or REPO_ROOT in args.root.resolve().parents:
        parser.error("refusing to write made-up flights into this repository")
    generate(args.root, args.days, seed=args.seed)
    print(f"wrote a {args.days}-day synthetic archive to {args.root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
