// Drive the real app-server against a loopback-only Responses fixture.
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withServer } from "../server/codex.ts";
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

let requests = 0;
const mock = createServer((req, res) => {
  req.resume();
  if (!req.url.endsWith("/responses")) {
    res.writeHead(404).end();
    return;
  }
  requests++;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  const emit = (type, fields) =>
    res.write("data: " + JSON.stringify({ type, ...fields }) + "\n\n");
  emit("response.created", {
    response: { id: "resp_" + requests, status: "in_progress", output: [] },
  });
  const item = {
    type: "message",
    id: "msg_" + requests,
    role: "assistant",
    content: [],
  };
  emit("response.output_item.added", { output_index: 0, item });
  emit("response.output_text.delta", {
    output_index: 0,
    item_id: item.id,
    content_index: 0,
    delta: "模拟分析结果",
  });

  setTimeout(() => {
    item.content.push({
      type: "output_text",
      text: "模拟分析结果",
      annotations: [],
    });
    emit("response.output_item.done", { output_index: 0, item });
    emit("response.completed", {
      response: { id: "resp_" + requests, status: "completed", output: [item] },
    });
    res.end();
  }, 350);
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
try {
  writeFileSync(
    join(home, "config.toml"),
    `model_provider="fixture"
[model_providers.fixture]
name="fixture"
base_url="http://127.0.0.1:${mock.address().port}/v1"
wire_api="responses"
[projects."${project}"]
trust_level="trusted"
`,
  );

  writeFileSync(join(home, "question.json"), JSON.stringify(config), {
    mode: 0o600,
  });
  const launches = [];
  const api = backend(home, home, async (id, wake = false) => {
    launches.push({ id, wake });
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
  const { text: prompt, fingerprint } = await run("analysisPreview");
  assert(!prompt.includes("example-hidden"));
  assert(prompt.includes("模拟工单"));
  await assert.rejects(
    run("spawn", { workspace: project, preview: "a".repeat(64) }),
    /重新预览/,
  );
  const params = { workspace: project, preview: fingerprint };
  const pending = run("spawn", params);
  await assert.rejects(run("spawn", params), /正在创建/);
  const { threadId } = await pending;
  assert.deepEqual(launches, [{ id: threadId, wake: true }]);
  assert((await run("list")).questions[0].threadIds.includes(threadId));
  await withServer(async (send) => {
    const queued = await send("thread/queue/list", { threadId });
    assert.equal(queued.data.length, 1);
    assert.equal(queued.data[0].input[0].text, prompt);
    assert.equal(requests, 0);
    const resumed = await send("thread/resume", { threadId });
    assert.equal(resumed.sandbox.type, "readOnly");
    assert.equal(resumed.approvalPolicy, "on-request");
    const until = Date.now() + 15000;
    while (Date.now() < until) {
      const { thread } = await send("thread/read", {
        threadId,
        includeTurns: true,
      });
      if (thread.turns?.at(-1)?.status === "completed") {
        assert(
          thread.turns[0].items.some(
            (i) => i.type === "agentMessage" && i.text === "模拟分析结果",
          ),
        );
        break;
      }
      await delay(80);
    }
    assert(
      Date.now() < until,
      "expected completion after desktop-style resume",
    );
    assert.equal(
      (await send("thread/queue/list", { threadId })).data.length,
      0,
    );
  });
  await run("navigate", { id: threadId });
  assert.deepEqual(launches[1], { id: threadId, wake: false });
  api.close();
  await withServer(async (send) => {
    const result = await send("thread/resume", { threadId });
    assert.equal(result.thread.turns.length, 1);
    await delay(500);
    assert.equal(requests, 1);
  });
  console.log(
    "PASS queue persisted across processes; resume consumed one message; local mock replied; reopen did not resend",
  );
} finally {
  mock.closeAllConnections();
  mock.close();
  process.chdir(tmpdir());
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
