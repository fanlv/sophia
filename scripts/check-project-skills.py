#!/usr/bin/env python3
import argparse
from collections import defaultdict
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile


IGNORED_PATHS = {".DS_Store", ".git", "__pycache__", "bin"}


def included(path):
    return not IGNORED_PATHS.intersection(path.parts)


def skill_name(path):
    lines = path.read_text(encoding="utf-8").splitlines()
    if lines and lines[0] == "---":
        for line in lines[1:]:
            if line == "---":
                break
            if line.startswith("name:"):
                return line.partition(":")[2].strip().strip("\"'")
    return None


def source_skills(source, names):
    found = {}
    for entry in source.rglob("SKILL.md"):
        if not included(entry.relative_to(source)):
            continue
        name = skill_name(entry)
        if name in names:
            if name in found:
                raise ValueError(f"{name} appears twice under {source}")
            found[name] = entry.parent
    missing = names - found.keys()
    if missing:
        raise ValueError(f"skills missing from {source}: {', '.join(sorted(missing))}")
    return found


def contents(folder):
    return {
        path.relative_to(folder): path.read_bytes()
        for path in folder.rglob("*")
        if path.is_file() and included(path.relative_to(folder))
    }


def previous_release(source, installed):
    if not shutil.which("git"):
        return None
    root = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=source,
                          capture_output=True, text=True)
    if root.returncode:
        return None
    root = Path(root.stdout.strip()).resolve()
    relative = source.relative_to(root)
    revisions = subprocess.check_output(["git", "log", "--all", "--format=%h", "--", str(relative)],
                                         cwd=root, text=True)
    for revision in revisions.splitlines():
        archive = subprocess.run(["git", "archive", "--format=tar", revision, str(relative)],
                                 cwd=root, capture_output=True)
        if archive.returncode:
            continue
        with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as version:
            archived = {}
            for entry in version:
                if entry.isfile():
                    path = Path(entry.name).relative_to(relative)
                    if included(path):
                        archived[path] = version.extractfile(entry).read()
        if archived == installed:
            return revision
    return None


def backup_skill(name, folder, backup_root):
    backup_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    backup = Path(tempfile.mkdtemp(prefix=f"{name}-", dir=backup_root)) / name
    shutil.copytree(folder, backup, symlinks=True)
    print(f"{name}: backed up local differences to {backup}")


def main():
    parser = argparse.ArgumentParser(description="Compare installed Sophia skills with the project source.")
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--backup-modified", type=Path, metavar="DIR")
    parser.add_argument("names", nargs="+")
    args = parser.parse_args()

    sources = source_skills(args.source.resolve(), set(args.names))
    installed = defaultdict(set)
    for entry in json.load(sys.stdin):
        if entry.get("name") in sources and entry.get("path"):
            installed[entry["name"]].add(Path(entry["path"]).expanduser().resolve())

    current = True
    for name, source in sorted(sources.items()):
        if not installed[name]:
            print(f"{name}: missing")
            current = False
        original = contents(source)
        for folder in sorted(installed[name]):
            present = contents(folder)
            if present == original:
                print(f"{name}: current ({folder})")
                continue
            current = False
            revision = previous_release(source, present)
            if revision:
                print(f"{name}: older checkout copy from {revision} ({folder})")
            elif args.backup_modified:
                backup_skill(name, folder, args.backup_modified)
            else:
                print(f"{name}: differs from the source and its Git history ({folder})")
    return 0 if current or args.backup_modified else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"error: {exc}")
