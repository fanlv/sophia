"""Run Sophia's Xcode targets and own only the simulator created for this run."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import uuid


def install_pods():
    pod = shutil.which("pod")
    if not pod:
        sys.exit("CocoaPods is required. Install it before building the iOS app.")
    # Homebrew's pod wrapper follows opt/ruby even when the packaged native
    # gems still require the Ruby version recorded in the bottle receipt.
    package = Path(pod).resolve().parents[1]
    receipt = package / "INSTALL_RECEIPT.json"
    gems = package / "libexec"
    if package.parent.name == "cocoapods" and receipt.is_file() and (gems / "bin/pod").is_file():
        dependencies = json.loads(receipt.read_text()).get("runtime_dependencies", [])
        for dependency in dependencies:
            if dependency.get("full_name") != "ruby":
                continue
            version = dependency.get("pkg_version") or dependency.get("version")
            if not version or not version[0].isdigit() or "/" in version:
                continue
            ruby = package.parents[1] / "ruby" / version / "bin/ruby"
            if ruby.is_file():
                subprocess.run([ruby, gems / "bin/pod", "install"], cwd="ios", check=True,
                               env={**os.environ, "GEM_HOME": str(gems)})
                return
    subprocess.run([pod, "install"], cwd="ios", check=True)


def own_simulator():
    # Only the build wrapper holds the write end. EOF also covers SIGKILL.
    device = subprocess.check_output([
        "xcrun", "simctl", "create", f"Sophia UI Tests {os.getpid()}", "iPhone 17 Pro",
    ], text=True).strip()
    owned = str(uuid.UUID(device)).upper()
    try:
        print(owned, flush=True)
        sys.stdin.buffer.read()
    finally:
        subprocess.run(["xcrun", "simctl", "shutdown", owned], stderr=subprocess.DEVNULL)
        subprocess.run(["xcrun", "simctl", "delete", owned], check=True)


@contextmanager
def simulator(destination):
    if destination:
        yield destination
        return
    with subprocess.Popen([sys.executable, __file__, "--own-simulator"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          start_new_session=True, text=True) as owner:
        try:
            device = owner.stdout.readline().strip()
            if not device:
                sys.exit("Could not create the temporary iOS simulator")
            yield "platform=iOS Simulator,id=" + str(uuid.UUID(device)).upper()
        finally:
            owner.stdin.close()
            if owner.wait() != 0:
                sys.exit("Temporary iOS simulator setup or cleanup failed")


def run_build(target, derived, destination):
    install_pods()
    if target == "pod-install":
        return
    args = ["xcodebuild", "-workspace", "ios/Sophia.xcworkspace", "-scheme", "Sophia",
            "-configuration", "Debug"]
    if target == "build-ios":
        subprocess.run(args + ["-destination", "generic/platform=iOS", "build"], check=True)
        return
    args += ["-derivedDataPath", derived, "CODE_SIGNING_ALLOWED=NO"]
    if target == "test-ios":
        subprocess.run(args + ["-destination", "generic/platform=iOS Simulator", "build"], check=True)
        return
    if target != "e2e-ios":
        sys.exit("Unknown iOS target: " + target)
    with simulator(destination) as selected:
        args += ["-destination", selected, "-parallel-testing-enabled", "NO"]
        if os.environ.get("IOS_ONLY_TEST"):
            args.append("-only-testing:" + os.environ["IOS_ONLY_TEST"])
        subprocess.run(args + ["test"], check=True)


def interrupt(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    if sys.argv[1:] == ["--own-simulator"]:
        own_simulator()
        sys.exit(0)
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)
    try:
        run_build(*sys.argv[1:])
    except subprocess.CalledProcessError as exc:
        sys.exit(exc.returncode)
