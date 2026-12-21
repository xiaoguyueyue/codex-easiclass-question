import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { strict as assert } from "node:assert";
import {
  prepareThread,
  nativeLinks,
  withServer,
  readThread,
} from "../server/codex.ts";
const home = mkdtempSync(join(tmpdir(), "question-check-"));
process.env.CODEX_HOME = process.env.HOME = home;
const project = join(home, "demo");
mkdirSync(project);
process.chdir(project);
try {
  await assert.rejects(prepareThread(join(home, "missing"), "demo"), /目录/);
  const id = await prepareThread(project, "demo");
  const persisted = await readThread(id);
  assert.equal(persisted.id, id);
  assert.equal(persisted.name, "demo 故障原因分析与排查建议");
  assert.deepEqual(nativeLinks(id), ["codex://threads/" + id]);
  assert.deepEqual(nativeLinks(id, true), [
    "codex://threads/wake/" + id,
    "codex://threads/" + id,
  ]);
  assert.throws(() => nativeLinks(id + "?prompt=bad"));
  const r = await withServer((send) => send("thread/resume", { threadId: id }));
  assert.equal(r.sandbox.type, "readOnly");
  assert.equal(r.approvalPolicy, "on-request");
  assert.equal(r.cwd, project);
  console.log(
    "PASS native routes, empty named thread, read-only defaults, cwd; no model or desktop launch",
  );
} finally {
  process.chdir(tmpdir());
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
