import assert from "node:assert/strict";
import { test } from "node:test";
import { validateFeedback } from "../shared/domain/questions.ts";
import type { QuestionMutation } from "../shared/schemas/questions.ts";
import { QuestionError } from "../server/questions/config.ts";
import { performQuestion } from "../server/questions/workflow.ts";
import { fixture, gateway, member, target, ticket, valid } from "./question-fixtures.ts";

const initial = ticket();
const submit = { action: "submit", ...target, revision: initial.revision, form: valid, replace: false } as const;
const saved = ticket({ revision: "written", form: { ...valid, comment: "" }, status: valid.status });

test("only confirmed matching form and workflow reads can complete a task", async (t) => {
  const store = fixture(t);
  let source = initial;
  const calls: string[] = [];
  const remote = gateway({
    async get() { calls.push("get"); return source; },
    async task() { calls.push("task"); return calls.includes("finish") ? null : { id: "task", node: "" }; },
    async update() { calls.push("update"); source = saved; },
    async finish() { calls.push("finish"); },
  });
  assert.equal(await performQuestion(store, remote, submit), "已提交");
  assert.deepEqual(calls, ["get", "task", "update", "get", "task", "finish", "task"]);
  assert.equal(store.read(target).active, false);
  assert.equal(store.read(target).saved, false);
  assert.equal(store.read(target).form.comment, valid.comment);
  await assert.rejects(performQuestion(store, remote, submit), /离开/);
  assert.equal(calls.filter((call) => call === "finish").length, 1);
});

test("missing evidence on readback prevents workflow submission", async (t) => {
  let written = false;
  let finished = false;
  const remote = gateway({
    async get() { return written ? { ...saved, evidence: [{ name: "image.png", url: "" }] } : initial; },
    async update() { written = true; },
    async finish() { finished = true; },
  });
  const image = { name: "image.png", type: "image/png", data: "iVBORw0KGgo=" } as const;
  await assert.rejects(performQuestion(fixture(t), remote, { ...submit, images: [image, image] }), /回读/);
  assert.equal(written, true);
  assert.equal(finished, false);
});

test("concurrent form changes and lost ownership stop every write", async (t) => {
  const store = fixture(t);
  let writes = 0;
  const remote = gateway({
    async get() { return ticket({ revision: "external" }); },
    async update() { writes++; },
    async finish() { writes++; },
  });
  await assert.rejects(performQuestion(store, remote, submit), /已变化/);
  assert.equal(store.read(target).base, initial.revision);
  assert.equal(store.read(target).item.revision, "external");
  assert.deepEqual(store.read(target).form, valid);
  remote.task = async () => null;
  await assert.rejects(performQuestion(store, remote, { ...submit, revision: "external" }), /未提交/);
  assert.equal(writes, 0);
  assert.equal(store.read(target).active, false);
});

test("partial writes are visible, retained for recovery and never automatically retried", async (t) => {
  const store = fixture(t);
  let source = initial;
  let updates = 0;
  let finishes = 0;
  const remote = gateway({
    async get() { return source; },
    async update() { updates++; source = saved; },
    async finish() { finishes++; throw new QuestionError("流程拒绝", true); },
  });
  await assert.rejects(performQuestion(store, remote, submit), /表单已更新/);
  assert.equal(store.read(target).base, saved.revision);
  assert.deepEqual(store.read(target).form, valid);
  assert.ok(store.read(target).warning);
  assert.equal(finishes, 1);
  await assert.rejects(performQuestion(store, remote, { ...submit, revision: saved.revision }), /表单已更新/);
  assert.equal(updates, 1);
  assert.equal(finishes, 2);
});

test("mismatched readback and node changes block the workflow transition", async (t) => {
  const store = fixture(t);
  let transitions = 0;
  const remote = gateway({
    async update() {},
    async finish() { transitions++; },
  });
  await assert.rejects(performQuestion(store, remote, submit), /回读/);
  assert.ok(store.read(target).saved);
  let written = false;
  remote.update = async () => { written = true; };
  remote.get = async () => written ? saved : initial;
  remote.task = async () => ({ id: written ? "other_task" : "original", node: "" });
  await assert.rejects(performQuestion(store, remote, submit), /节点已变化/);
  assert.equal(transitions, 0);
  assert.ok(store.read(target).saved);
});

test("transfer and return require an opinion, skip form writes and confirm the departure", async (t) => {
  for (const action of [
    { action: "transfer", ...target, revision: initial.revision, recipient: "00002", comment: "请协助" },
    { action: "rollback", ...target, revision: initial.revision, node: 2, comment: "请补充资料" },
  ] satisfies QuestionMutation[]) {
    const store = fixture(t);
    let done = false;
    const remote = gateway({
      async task() { return done ? null : { id: "task", node: "" }; },
      async timeline() {
        const step = { id: "task", actor: "", node: "复核", action: "", started: 1, finished: null, current: true, flowId: 3 };
        return [step, { ...step, id: "prior", node: "受理", flowId: 2, finished: 1, current: false }];
      },
      async finish(request, task) { assert.deepEqual(request, action); assert.equal(task, "task"); done = true; },
    });
    if (action.action === "transfer") {
      await assert.rejects(performQuestion(store, remote, { ...action, recipient: member }), /自己/);
    }
    await assert.rejects(performQuestion(store, remote, { ...action, comment: " " }), /操作意见/);
    assert.equal(done, false);
    const result = await performQuestion(store, remote, action);
    assert.equal(result, action.action === "transfer" ? "已转交" : "已打回");
    assert.equal(store.read(target).active, false);
  }
});

test("required fields, resolution states and actual effort are checked before remote calls", () => {
  for (const status of ["已解待确认", "已解", "未解", "挂起"]) assert.equal(validateFeedback({ ...valid, status }), null);
  for (const duration of ["", "-1", "0", "NaN", "1e4"]) assert.ok(validateFeedback({ ...valid, duration }));
  for (const key of ["type", "analysis", "solution", "status"]) assert.ok(validateFeedback({ ...valid, [key]: " " }));
});
