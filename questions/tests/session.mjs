import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { strict as assert } from "node:assert";
import {
  prepareThread,
  validateResume,
  withServer,
  readThread,
  listThreads,
  directory,
} from "../server/codex.ts";
async function createThread(a, serial) {
  const threadId = await prepareThread(a, serial);
  const r = await withServer((send) => send("thread/resume", { threadId }));
  return { threadId, restricted: validateResume(a, r) };
}
const home = mkdtempSync(join(tmpdir(), "question-check-"));
process.env.CODEX_HOME = process.env.HOME = home;
const project = join(home, "demo");
mkdirSync(project);
process.chdir(project);
try {
  const { models } = await directory([]);
  const m = models.at(-1);
  assert(m);
  const a = {
    workspace: project,
    model: m.id,
    effort: m.efforts.at(-1),
    sandbox: "read-only",
  };
  await assert.rejects(
    createThread({ ...a, sandbox: "danger-full-access" }, "demo"),
    /确认/,
  );
  await assert.rejects(
    createThread({ ...a, workspace: join(home, "missing") }, "demo"),
    /目录/,
  );
  const limited = await createThread(
    { ...a, sandbox: "workspace-write" },
    "limited",
  );
  assert(limited.restricted);
  writeFileSync(
    join(home, "config.toml"),
    '[projects."' + project + '"]\ntrust_level="trusted"',
  );
  for (const sandbox of ["read-only", "workspace-write"]) {
    const { threadId: id, restricted } = await createThread(
      { ...a, sandbox },
      "demo",
    );
    assert(!restricted);
    const threads = await listThreads([id]);
    console.log(
      "models:",
      models.length,
      "created threads listed:",
      threads.length,
    );
    const persisted = await readThread(id);
    assert.equal(persisted.id, id);
    assert.equal(persisted.name, "demo 故障原因分析与排查建议");
    const r = await withServer((send) =>
      send("thread/resume", { threadId: id }),
    );
    assert.equal(r.model, a.model);
    assert.equal(
      r.sandbox.type,
      sandbox === "read-only" ? "readOnly" : "workspaceWrite",
    );
    assert.equal(r.reasoningEffort, a.effort);
    assert.equal(r.approvalPolicy, "on-request");
    assert.equal(r.cwd, project);
    console.log("PASS persisted model, effort, permission and cwd");
  }
  console.log("PASS empty named thread; no turn or deep link");
} finally {
  process.chdir(tmpdir());
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
