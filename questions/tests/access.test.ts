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
  const id = "12345678-1234-4123-8123-123456789012";
  for (const action of ["conversation", "follow", "interrupt", "spawn"])
    assert(
      !input.safeParse({ action, member, threadId: id, prompt: "test" })
        .success,
    );
  await assert.rejects(run({ action: "navigate", id, member }), /未关联/);
  assert(
    !input.safeParse({
      action: "prefill",
      member,
      id: "case_01",
      workspace: dir,
      prompt: "override",
    }).success,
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

import { analysisText, redact } from "../server/analysis.ts";
test("native handoff excludes ticket body and masks labelled credentials in templates", () => {
  const item = {
    serial: "Q-23",
    url: "https://forms.example.org/23",
    description:
      '测试账号：demo-hidden\n登录密码：value hidden\n密码 hidden\n密码=hidden\npassword: hidden\n"pwd": "hidden words"\nAuthorization: Bearer hidden\nAPI_KEY=hidden\nToken:hidden\n口令：\n\n  hidden\n无法登录',
  };
  const result = analysisText(item, {
    context: "上下文 {{serial}}",
    firstMessage: "分析 {{serial}}",
  });
  assert.equal(result, "分析 Q-23\n\n上下文 Q-23");
  const masked = analysisText(item, {
    firstMessage: "分析 {{serial}}",
    context: item.description,
  });
  assert(!masked.includes("hidden"));
  assert(masked.includes("[已隐藏]"));
  assert(masked.endsWith("无法登录"));
  assert(item.description.includes("hidden"));
  assert.equal(redact("密码重置页面报错"), "密码重置页面报错");
});

test("both prompt templates use the current record link without recursive substitution", () => {
  for (const serial of ["A", "B"]) {
    const url = "https://forms.example.org/data/" + serial + "/qr_link";
    const result = analysisText(
      { serial, url },
      {
        firstMessage: "{{serial}}\n简道云地址：{{url}}",
        context: "原单：{{url}}",
      },
    );
    assert(
      result.startsWith(serial + "\n简道云地址：" + url + "\n\n原单：" + url),
    );
  }
  assert.equal(
    questionAnalysisPrompt(
      "{{url}}",
      "{{serial}} {{url}}",
      "https://forms.example.org",
    ),
    "{{url}} https://forms.example.org",
  );
});
