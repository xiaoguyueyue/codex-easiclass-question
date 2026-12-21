"""Run the desktop CLI against two Git revisions, without a GitHub account.
The temporary Git configuration rewrites only a .invalid URL to a local repo.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
cli = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
slug = "codex-easiclass-question"
url = "https://example.invalid/tests/" + slug + ".git"

with tempfile.TemporaryDirectory() as temp:
    repo = Path(temp) / "source"
    repo.mkdir()
    env = dict(PATH="/usr/bin:/bin", HOME=temp, CODEX_HOME=temp, TMPDIR=temp,
               GIT_TERMINAL_PROMPT="0", GIT_CONFIG_NOSYSTEM="1")
    def run(*cmd):
        return subprocess.check_output(cmd, cwd=repo, env=env, text=True, timeout=35)
    def git(*cmd):
        return run("/usr/bin/git", *cmd)
    def plugin(*cmd):
        return run(cli, "plugin", *cmd)
    git("init", "-b", "main")
    git("config", "user.name", "Example")
    git("config", "user.email", "example@example.invalid")
    git("config", "--global", "url." + repo.as_uri() + ".insteadOf", url)
    for name in (".agents", "plugins"):
        shutil.copytree(root / name, repo / name, ignore=shutil.ignore_patterns(".DS_Store"))
    meta = repo / "plugins/questions/.codex-plugin/plugin.json"
    actual = meta.read_text()
    version = json.loads(actual)["version"]
    meta.write_text(json.dumps(dict(json.loads(actual), version="0.0.1")))
    git("add", ".")
    git("commit", "-m", "Test previous release")
    print(plugin("marketplace", "add", url))
    print(plugin("add", slug + "@" + slug))
    cache = Path(temp) / "plugins/cache" / slug / slug
    assert (cache / "0.0.1/server.mjs").exists()
    meta.write_text(actual)
    git("commit", "-am", "Test current release")
    print(plugin("marketplace", "upgrade", slug))
    print(plugin("list", "-m", slug, "--json")[:1600])
    if not (cache / version / "server.mjs").exists():
        print(plugin("add", slug + "@" + slug))
    assert (cache / version / ".codex-plugin/plugin.json").read_text() == actual
    print("PASS Git marketplace 0.0.1 ->", version)
