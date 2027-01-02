"""Run native timer execution and Job navigation E2E against a disposable backend."""

import argparse
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time
from http.cookiejar import CookieJar
from urllib.request import HTTPCookieProcessor, Request, build_opener


def available_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def seed_timer(address, backend):
    client = build_opener(HTTPCookieProcessor(CookieJar()))
    csrf = ""

    def call(path, data=None):
        request = Request(
            f"{address}/api/v1/{path}",
            data=json.dumps(data).encode() if data is not None else None,
            headers={"Content-Type": "application/json", "X-CSRF-Token": csrf},
        )
        with client.open(request, timeout=5) as response:
            return json.load(response)

    deadline = time.monotonic() + 30
    while True:
        try:
            if backend.poll() is not None:
                raise RuntimeError(f"Test backend exited with status {backend.returncode}")
            if not call("health")["instanceId"].startswith(f"{backend.pid}-"):
                raise RuntimeError("Unexpected backend on timer test port")
            break
        except OSError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.25)

    test_password = "Timer-Test-Password-1"
    csrf = call("auth/init", {
        "username": "timer-admin", "password": test_password, "confirmPassword": test_password,
    })["csrfToken"]
    def run_timer(name, script, status):
        workflow = call("graph/workflow", {
            "name": f"{name} workflow",
            "config": {
                "nodes": [
                    {"id": "start", "type": "start"},
                    {"id": "shell", "type": "shell", "title": "Native timer shell", "config": {"script": script}},
                    {"id": "end", "type": "end"},
                ],
                "edges": [
                    {"id": "start-shell", "sourceNodeId": "start", "targetNodeId": "shell"},
                    {"id": "shell-end", "sourceNodeId": "shell", "targetNodeId": "end"},
                ],
            },
        })["workflow"]["id"]
        plan = {
            "name": name, "kind": "graph", "cronExpr": "0 0 1 1 *",
            "graphWorkflowId": workflow, "enabled": True,
        }
        preview = call("schedule/preview", plan)
        timer = call("schedule/create", {**plan, "expectedApproval": preview["approvalPreview"]})["schedule"]["id"]
        call(f"schedule/{timer}/run", {"clientRequestId": "native-timer-run"})
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            records = call(f"schedule/executions?scheduleId={timer}")["executions"]
            if records and records[0]["status"] == status:
                assert records[0].get("jobId"), records[0]
                return
            time.sleep(0.25)
        raise RuntimeError(f"Timer did not reach {status}: {records!r}")

    run_timer("Native failed timer E2E", "echo native-timer-failure >&2; exit 17", "failed")
    run_timer("Native timer E2E", "echo native-timer-marker", "completed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--destination", default="")
    parser.add_argument("--derived-data", default="/tmp/quartet-timer-ios")
    settings = parser.parse_args()
    repo = Path(__file__).resolve().parents[2]
    with tempfile.TemporaryDirectory(prefix="quartet-timer-ios-") as directory:
        sandbox = Path(directory)
        binary = sandbox / "sophia-timer-e2e"
        certs = sandbox / "certs"
        certs.mkdir()
        subprocess.run(["python3", "scripts/serial-build.py", "go", "build", "-o", str(binary),
                        "./backend/cmd/web"], cwd=repo, check=True)
        port = available_port()
        address = f"http://127.0.0.1:{port}"
        backend_env = {
            "HOME": str(sandbox), "LOCAL_MEMORY": str(sandbox / "memory"),
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "SOPHIA_PATH_ONLY": "1",
            "SOPHIA_CERTS_DIR": str(certs), "SOPHIA_LISTEN_ADDR": f"127.0.0.1:{port}",
        }
        with (sandbox / "backend.log").open("w+") as log:
            backend = subprocess.Popen([str(binary)], cwd=repo, env=backend_env, stdout=log, stderr=log)
            try:
                seed_timer(address, backend)
                subprocess.run([
                    "make", "e2e-ios", f"IOS_TEST_DESTINATION={settings.destination}",
                    f"IOS_DERIVED_DATA={settings.derived_data}",
                    "IOS_ONLY_TEST=SophiaUITests/SophiaUITests/testTimerExecutionsAndJobOnIsolatedBackend",
                ], cwd=repo, env={**os.environ, "TEST_RUNNER_QUARTET_TIMER_E2E_URL": address}, check=True)
            except Exception:
                log.seek(0)
                print(log.read())
                raise
            finally:
                backend.terminate()
                try:
                    backend.wait(25)
                except subprocess.TimeoutExpired:
                    backend.kill()
                    backend.wait()


if __name__ == "__main__":
    def interrupt(signum, _frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)
    main()
