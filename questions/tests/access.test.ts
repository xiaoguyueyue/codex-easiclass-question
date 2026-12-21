import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { backend } from "../server/backend.ts";
import { input } from "../shared/rpc.ts";
import { config, member } from "./question-fixtures.ts";
import { questionAnalysisPrompt } from "../shared/domain/questions.ts";

test("Empty profile gates all data, ignores legacy defaults and remembers explicit setup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "question-gate-"));
  writeFileSync(
    join(dir, "question.json"),
    JSON.stringify({ ...config, initialMember: member }),
    { mode: 0o600 },
  );
  const fetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (_, init) => {
    requests++;
    const { operate } = JSON.parse(String(init?.body));
    return Response.json({ data: operate === "fields" ? { widgets: [] } : [] });
  };
  let api = backend(dir);
  t.after(() => {
    api.close();
    globalThis.fetch = fetch;
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (a: unknown) => api.run(input.parse(a)) as Promise<any>;
  const board = await run({ action: "list" });
  assert.equal(board.configured, true);
  assert.equal(board.member, "");
  assert.deepEqual(board.questions, []);
  assert(
    !input.safeParse({ action: "identify", member: " ", previous: "" }).success,
  );
  for (const action of [
    "profiles",
    "index",
    "directory",
    "preferences",
    "drafts",
    "feedbackOptions",
    "sync",
  ])
    await assert.rejects(run({ action, member }), /请先填写成员编号/);
  assert.equal(requests, 0);
  const next = await run({ action: "identify", member, previous: "" });
  assert.equal(next.member, member);
  assert(requests > 0);
  for (const action of ["conversation", "follow", "interrupt"])
    await assert.rejects(
      run({
        action,
        member,
        threadId: "12345678-1234-4123-8123-123456789012",
        prompt: "test",
      }),
      /未关联/,
    );
  const settings = {
    workspace: dir,
    context: "",
    firstMessage: "测试 {{serial}} {{serial}}",
  };
  assert.equal(questionAnalysisPrompt("A", settings.firstMessage), "测试 A A");
  assert(
    !input.safeParse({
      action: "savePreferences",
      member,
      settings: { ...settings, firstMessage: " " },
    }).success,
  );
  assert(
    !input.safeParse({
      action: "savePreferences",
      member,
      settings: { ...settings, context: "a".repeat(4001) },
    }).success,
  );
  await run({ action: "savePreferences", settings, member });
  await new Promise((resolve) => setImmediate(resolve));
  api.close();
  api = backend(dir);
  assert.equal((await run({ action: "list" })).member, member);
  assert.deepEqual(await run({ action: "preferences" }), settings);
});
