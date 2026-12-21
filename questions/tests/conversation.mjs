// Drive the real app-server against a loopback-only Responses fixture.
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { directory, prepareThread, validateResume } from "../server/codex.ts";
import { conversations } from "../server/conversation.ts";
const home = mkdtempSync(join(tmpdir(), "question-chat-"));
process.env.HOME = process.env.CODEX_HOME = home;
const project = join(home, "demo");
mkdirSync(project);
process.chdir(project);
const controller = new AbortController();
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
  if (requests > 2) return;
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
  const m = (await directory([])).models.at(-1);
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
  const options = {
    workspace: project,
    model: m.id,
    sandbox: "read-only",
    effort: m.efforts[0],
  };
  const threadId = await prepareThread(options, "demo");
  const chat = conversations(controller.signal);
  async function run(first, stop = false) {
    const state = await chat.start(
      threadId,
      first ? "分析样例" : "继续",
      first,
      () => {},
      first ? (r) => validateResume(options, r) : undefined,
    );
    const until = Date.now() + 20000;
    let sawDelta = false;
    while (state.running && Date.now() < until) {
      await delay(20);
      if (state.running && state.messages.at(-1)?.text === "模拟分析结果") {
        sawDelta = true;
        if (stop) {
          await chat.interrupt(threadId);
          break;
        }
      }
    }
    for (let i = 0; i < 150 && state.running; i++) await delay(20);
    console.log(
      "turn",
      requests,
      "running",
      state.running,
      "issue",
      state.issue,
      "stream",
      sawDelta,
    );
    assert(!state.running);
    assert.equal(state.issue, stop ? "已停止" : "");
    assert(sawDelta);
  }
  await run(true);
  await run(false);
  const saved = await conversations(controller.signal).view(threadId);
  assert.equal(saved.messages.filter((m) => m.role === "assistant").length, 2);
  await run(false, true);
  console.log(
    "PASS local server: first turn, streaming, follow-up, reopen, interrupt",
  );
} finally {
  controller.abort();
  mock.closeAllConnections();
  mock.close();
  process.chdir(tmpdir());
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
