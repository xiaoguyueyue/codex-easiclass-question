import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backend } from "../server/backend.ts";
import { DatabaseSync } from "node:sqlite";
import { createQuestionStore } from "../server/store/question-store.ts";
import { config, ticket, target } from "./question-fixtures.ts";
import { input } from "../shared/rpc.ts";
const home = mkdtempSync(join(tmpdir(), "question-chat-"));
process.env.HOME = process.env.CODEX_HOME = home;
const project = join(home, "demo");
mkdirSync(project);
process.chdir(project);

try {
  writeFileSync(join(home, "question.json"), JSON.stringify(config), {
    mode: 0o600,
  });
  const launches = [];
  const api = backend(home, home, async (url) => {
    launches.push(new URL(url));
  });
  const db = new DatabaseSync(join(home, "questions.db"));
  const store = createQuestionStore(db);
  store.initialize(target.member);
  store.apply(
    target.member,
    [ticket({ description: "密码：example-hidden\n模拟工单" })],
    new Map(),
  );
  db.close();
  const run = (action, params) =>
    api.run(input.parse({ action, ...target, ...params }));
  const source = ticket();
  const initial = await run("analysisPreview");
  assert(
    initial.text.startsWith(
      `简道云流水号：${source.serial}\n简道云地址：${source.url}\n请结合问题描述和附件，排查问题的实际原因，提供排查依据和解决建议。`,
    ),
  );
  const prefs = await run("preferences");
  await run("savePreferences", {
    settings: {
      ...prefs,
      firstMessage: prefs.firstMessage.replace("简道云地址：{{url}}\n", ""),
    },
  });
  const { text: prompt, fingerprint } = await run("analysisPreview");
  assert.equal(prompt, initial.text);
  assert.equal(prompt.split(source.url).length, 2);
  assert(!prompt.includes("example-hidden"));
  assert(!prompt.includes("模拟工单"));
  assert(!prompt.includes("密码："));
  assert(prompt.includes("请先打开简道云地址"));
  await assert.rejects(
    run("prefill", { workspace: project, preview: "a".repeat(64) }),
    /重新预览/,
  );
  const params = { workspace: project, preview: fingerprint };
  assert.equal(launches.length, 0);
  const result = await run("prefill", params);
  assert.match(result.message, /尚未发送/);
  assert.equal(launches.length, 1);
  const draft = launches[0];
  assert.equal(draft.origin, "null");
  assert.equal(draft.pathname, "/new");
  assert.equal(draft.searchParams.get("path"), project);
  assert.equal(draft.searchParams.get("prompt"), prompt);
  assert.deepEqual((await run("list")).questions[0].threadIds, []);
  assert(!input.safeParse({ ...params, ...target, action: "spawn" }).success);
  api.close();
  console.log(
    "PASS validated link-only draft, no ticket body, no new thread, no auto-send, legacy spawn rejected",
  );
} finally {
  process.chdir(tmpdir());
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
