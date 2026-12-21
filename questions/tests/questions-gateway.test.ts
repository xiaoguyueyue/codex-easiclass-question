import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { questionsProcedure, type QuestionMutation } from "../shared/schemas/questions.ts";
import { configSchema, readQuestionConfig, withMetadata } from "../server/questions/config.ts";
import { createGateway, parseQuestion, taskFor } from "../server/questions/gateway.ts";
import { config, member, raw, target, ticket, valid } from "./question-fixtures.ts";

test("configuration is private, rejects unsafe endpoints and supports missing metadata permissions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sample-forms-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readQuestionConfig(dir), null);
  const file = join(dir, "question.json");
  writeFileSync(file, JSON.stringify({...config,initialMember:"ignored"}), { mode: 0o600 });
  assert.deepEqual(readQuestionConfig(dir), configSchema.parse(config));
  if (process.platform !== "win32") {
    chmodSync(file, 0o644);
    assert.throws(() => readQuestionConfig(dir), /0600/);
  }
  assert.ok(!configSchema.safeParse({ ...config, endpoint: "http://example.org" }).success);
  const source = createGateway(config, undefined, async () => new Response(config.apiKey, { status: 401 }));
  await source.metadata();
  assert.match(source.options.warning, /401/);
  assert.equal(source.options.warning.includes(config.apiKey), false);
  assert.deepEqual(source.options.types, config.types);
  assert.deepEqual(source.options.missing, []);
  await assert.rejects(source.active(member), /401/);
  const insecure = createGateway(config, undefined, async () => { throw new Error(config.apiKey); });
  await assert.rejects(insecure.active(member), (error) => error instanceof Error && !error.message.includes(config.apiKey));
});

test("metadata fills only unambiguous fields and preserves configured aliases", () => {
  const result = withMetadata({ ...config, fields: { ...config.fields, cause: undefined, confirmer: undefined } }, {
    widgets: [
      { name: "alternate", label: "问题类型", alias: "type", items: [{ text: "示例" }] },
      { name: "category", label: "产生原因", items: [{ value: "新选项" }] },
      { name: "manager", label: "确认人" }, { name: "delegate", label: "确认人" },
    ],
  });
  assert.equal(result.fields.type, "type");
  assert.deepEqual(result.types, ["示例"]);
  assert.equal(result.fields.cause, "category");
  assert.deepEqual(result.causes, ["新选项"]);
  assert.equal(result.fields.confirmer, undefined);
});

test("history query includes all states, advances by id, overlaps recent edits and rejects cross-member data", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => raw(`row_${String(i).padStart(3,"0")}`, i % 4));
  const requests: { data_id?: string; filter: { cond: { field: string; value: unknown[] }[] } }[] = [];
  let response = rows;
  const source = createGateway(config, undefined, async (url, init) => {
    assert.equal(url, config.endpoint);
    assert.ok(new Headers(init?.headers).get("apikey") === config.apiKey);
    assert.equal(init?.redirect, "error");
    requests.push(JSON.parse(String(init?.body)).data);
    return Response.json([{ result: "success", data: response }]);
  });
  const page = await source.history(member, null, null);
  assert.equal(page.next, rows[99]._id);
  assert.equal(page.items.length, 100);
  assert.deepEqual(requests[0].filter.cond.map((c) => c.field), ["owner"]);
  assert.deepEqual(requests[0].filter.cond[0].value, [member]);
  response = [];
  const since = Date.parse("2025-01-02T01:02:03Z");
  await source.history(member, page.next, since);
  assert.equal(requests[1].data_id, page.next);
  assert.deepEqual(requests[1].filter.cond[1].value, [new Date(since - 120_000).toISOString(), null]);
  await source.active(member);
  assert.deepEqual(requests[2].filter.cond.map((c) => c.field), ["owner", "flowState"]);
  response = [rows[99]];
  await assert.rejects(source.history(member, page.next, null), /分页顺序/);
  response = [raw("other", 0, "someone")];
  await assert.rejects(source.history(member, null, null), /成员/);
  await assert.rejects(source.active(member), /筛选条件/);
});

test("only actionable tasks of the exact member and instance are eligible", () => {
  const task = { task_id: "node", status: 0, assignee: { username: member } };
  const flow = { instance_id: target.id, status: 0, tasks: [task] };
  assert.deepEqual(taskFor(flow, target.id, member), { id: "node", node: "" });
  assert.equal(taskFor(flow, target.id, "1"), null);
  assert.equal(taskFor({ ...flow, status: 1 }, target.id, member), null);
  assert.throws(() => taskFor(flow, "other", member), /无法确认/);
  assert.throws(() => taskFor({ ...flow, status: undefined }, target.id, member), /无法确认/);
  assert.throws(() => taskFor({ ...flow, tasks: [task, task] }, target.id, member), /多个/);
});

test("source revision ignores renewed URLs but changes when form content changes", () => {
  const row = (link: string, progress = "") => parseQuestion(config, { ...raw(), progress,
    files: [{ name: "sample.txt", url: link }], proof: [{ name: "example.png", url: "javascript:void(0)" }],
  });
  const original = row("https://example.org/first");
  assert.equal(original.evidence[0].url, "");
  assert.equal(original.revision, row("https://example.org/next").revision);
  assert.notEqual(original.revision, row("https://example.org/next", "已解").revision);
  assert.ok(original.url.endsWith(`/data/${target.id}/qr_link`));
  assert.ok(!original.url.includes(config.apiKey));
});

test("upload transaction is bound to the mapped form write, with comments only on the workflow", async () => {
  let uploadId = "";
  const payloads: { operate: string; data: Record<string, unknown> }[] = [];
  const source = createGateway(config, undefined, async (url, init) => {
    if (init?.body instanceof FormData) {
      assert.equal(url, config.uploadEndpoint);
      uploadId = String(init.body.get("transaction_id"));
      assert.ok(uploadId);
      assert.equal((init.body.get("file") as File).name, "example.png");
      return Response.json({ data: [{ transaction_id: uploadId, key: "uploaded" }] });
    }
    payloads.push(JSON.parse(String(init?.body)));
    return Response.json({ result: "success" });
  });
  const action: Extract<QuestionMutation, { action: "submit" }> = {
    action: "submit", ...target, revision: "base", form: valid, replace: false,
    image: { name: "example.png", type: "image/png", data: "iVBORw0KGgo=" },
  };
  await assert.rejects(source.update(action, ticket({ evidence: [{ name: "old", url: "" }] })), /覆盖/);
  await assert.rejects(source.update({ ...action, form: { ...valid, confirmer: "helper" } }, ticket()), /确认人/);
  await assert.rejects(source.update({ ...action, image: { name: "sample.png", type: "image/png", data: "aGVsbG8=" } }, ticket()), /有效截图/);
  assert.equal(uploadId, "");
  await source.update(action, ticket());
  await source.finish(action, "task");
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].data.transaction_id, uploadId);
  const values = payloads[0].data.data as Record<string, { value: unknown }>;
  assert.equal(values.hours.value, 0.5);
  assert.equal(values.progress.value, valid.status);
  assert.deepEqual(values.proof.value, ["uploaded"]);
  assert.ok(!("comment" in values));
  assert.deepEqual(payloads[1], {
    operate: "submit", data: { username: member, instance_id: target.id, task_id: "task", comment: valid.comment },
    appid: config.appId, tableid: config.formId,
  });
  assert.ok(!questionsProcedure.input.safeParse({ ...action, member: 1 }).success);
});

test("same-named evidence uses one transaction and one ordered write only after all uploads succeed", async () => {
  const ids: string[] = [];
  const writes: { transaction_id: string; data: { proof: { value: string[] } } }[] = [];
  const source = createGateway(config, undefined, async (_, init) => {
    if (init?.body instanceof FormData) {
      const transaction = String(init.body.get("transaction_id"));
      ids.push(transaction);
      assert.equal((init.body.get("file") as File).name, "image.png");
      return Response.json({ data: [{ transaction_id: ids.length === 2 ? "invalid" : transaction, key: `file-${ids.length}` }] });
    }
    writes.push(JSON.parse(String(init?.body)).data);
    return Response.json({ result: "success" });
  });
  const image = { name: "image.png", type: "image/png", data: "iVBORw0KGgo=" } as const;
  const action = { action: "submit", ...target, revision: "base", form: valid, replace: false,
    images: [image, image] } satisfies QuestionMutation;
  assert.ok(questionsProcedure.input.safeParse(action).success);
  assert.ok(!questionsProcedure.input.safeParse({ ...action, image }).success);
  assert.ok(!questionsProcedure.input.safeParse({ ...action, images: Array(11).fill(image) }).success);
  await assert.rejects(source.update({ ...action, images: [image, { ...image, data: "aGVsbG8=" }] }, ticket()), /有效截图/);
  assert.equal(ids.length, 0);
  await assert.rejects(source.update(action, ticket()), /上传结果无效/);
  assert.equal(writes.length, 0);
  await source.update(action, ticket());
  assert.equal(writes.length, 1);
  assert.equal(ids[2], ids[3]);
  assert.equal(writes[0].transaction_id, ids[2]);
  assert.deepEqual(writes[0].data.proof.value, ["file-3", "file-4"]);
});

test("mapped transfer and return actions keep the actor, recipient and destination node distinct", async () => {
  const payloads: { operate: string; data: Record<string, unknown> }[] = [];
  const source = createGateway(config, undefined, async (_url, init) => {
    payloads.push(JSON.parse(String(init?.body)));
    return Response.json({ result: "success" });
  });
  const base = { ...target, revision: "sample", comment: "示例意见" };
  await source.finish({ ...base, action: "transfer", recipient: "00002" }, "current");
  await source.finish({ ...base, action: "rollback" }, "current");
  await source.finish({ ...base, action: "rollback", node: 5 }, "current");
  const common = { username: member, instance_id: target.id, task_id: "current", comment: base.comment };
  assert.deepEqual(payloads.map((p) => p.operate), ["transfer", "rollback", "rollback"]);
  assert.deepEqual(payloads.map((p) => p.data), [{ ...common, transfer_username: "00002" }, common, { ...common, flow_id: 5 }]);
});
