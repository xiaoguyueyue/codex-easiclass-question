import assert from "node:assert/strict";
import { nativeDraft, nativeThread } from "../server/codex.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

const workspace = mkdtempSync(join(tmpdir(), "项目 + # & ? "));
try {
  const prompt = "预填内容 + & # ? % =\n第二行 😃";
  const draft = new URL(await nativeDraft(workspace, prompt));
  assert.equal(draft.protocol, "codex:");
  assert.equal(draft.host, "threads");
  assert.equal(draft.pathname, "/new");
  assert.deepEqual(
    [...draft.searchParams],
    [
      ["path", workspace],
      ["prompt", prompt],
    ],
  );
  assert.equal(draft.hash, "");
  const blank = new URL(await nativeDraft("", prompt));
  assert.deepEqual([...blank.searchParams], [["prompt", prompt]]);
  await assert.rejects(nativeDraft(join(workspace, "missing"), prompt), /目录/);
  const id = randomUUID();
  assert.equal(nativeThread(id), "codex://threads/" + id);
  assert.throws(() => nativeThread(id + "?prompt=bad"));
  console.log(
    "PASS native new-chat path, multiline Unicode and reserved characters, current project, existing thread",
  );
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
