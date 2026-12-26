"""Serialize memory-intensive Make targets across local macOS worktrees."""
import fcntl
import os
from pathlib import Path
import sys

# Keep the lock inode stable. The OS releases the lock on exit, even if the
# command crashes. Do not put it under a per-run TMPDIR or in the checkout.
cache = Path.home() / "Library" / "Caches" / "sophia"
cache.mkdir(parents=True, exist_ok=True)
with (cache / "build.lock").open("a") as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("Waiting for the previous Sophia build or test to finish...", flush=True)
        fcntl.flock(lock, fcntl.LOCK_EX)
    os.set_inheritable(lock.fileno(), True)
    os.execvp(sys.argv[1], sys.argv[1:])
