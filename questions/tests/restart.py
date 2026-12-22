"""A page read from one stdio worker must still work after reopening Codex."""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile

signal.alarm(35)
root = Path(__file__).resolve().parents[2] / "plugins/questions"
spec = json.loads((root / ".mcp.json").read_text())["mcpServers"]["questions"]


def start(home):
    return subprocess.Popen(
        [spec["command"], *spec["args"]], cwd=root, text=True,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, CODEX_HOME=home, HOME=home),
    )


def rpc(worker, method, **params):
    worker.stdin.write(json.dumps(dict(jsonrpc="2.0", id=1, method=method, params=params)) + "\n")
    worker.stdin.flush()
    return json.loads(worker.stdout.readline())


def send(worker, method, **params):
    return rpc(worker, method, **params)["result"]


def page(worker):
    send(worker, "initialize", protocolVersion="2025-11-25")
    uri = send(worker, "resources/list")["resources"][0]["uri"]
    html = send(worker, "resources/read", uri=uri)["contents"][0]["text"]
    view = re.search(r'view:\s*"([a-f0-9-]{36})"', html)[1]
    assert view not in uri
    return uri, view


def query(worker, view, tool="questions_read"):
    return send(worker, "tools/call", name=tool, arguments={
        "view": view, "payload": json.dumps({"action": "list"}),
    })


def stop(worker):
    worker.stdin.close()
    assert worker.wait(timeout=5) == 0


with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as other:
    workers = [start(home), start(home), start(other)]
    try:
        uri, view = page(workers[0])
        assert not query(workers[0], view)["isError"]
        print("Initial list: OK")
        second, foreign = workers[1:]
        second_uri, _ = page(second)
        _, foreign_view = page(foreign)
        stop(workers[0])
        restarted = start(home)
        workers.append(restarted)
        send(restarted, "initialize", protocolVersion="2025-11-25")
        result = query(restarted, view)
        if result["isError"]:
            raise AssertionError("Cached page after restart: " + result["content"][0]["text"])
        assert not json.loads(result["content"][0]["text"])["member"]
        assert second_uri == uri == "ui://questions/inbox-v1.html"
        canonical = send(restarted, "resources/read", uri=uri)["contents"][0]
        alias = "ui://questions/inbox-0123456789abcdef0123.html"
        cached = send(restarted, "resources/read", uri=alias)["contents"][0]
        assert cached == dict(canonical, uri=alias)
        for bad in [None, [alias], alias + "?x", alias + "/other", alias.replace("questions", "other")]:
            assert rpc(restarted, "resources/read", uri=bad)["error"]["code"] == -32602
        print("PASS fixed resource URI, legacy cache alias and rejection of unrelated requests")
        key = Path(home) / "plugins/data/codex-easiclass-question/view.key"
        assert key.stat().st_mode & 0o777 == 0o600
        assert not query(second, view)["isError"]
        assert query(restarted, foreign_view)["isError"]
        assert query(restarted, "")["isError"]
        assert query(restarted, view, "questions_change")["isError"]
        print("PASS cached page after restart, concurrent workers, separate homes, read/write guard")
    finally:
        for process in workers:
            if process.poll() is None:
                stop(process)
