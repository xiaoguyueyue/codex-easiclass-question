import assert from "node:assert/strict";
import { test } from "node:test";
import { groupQuestions, inboxGroups, questionHeading, questionWorkflow, selectQuestions } from "../shared/domain/questions.ts";
import { questionsProcedure } from "../shared/schemas/questions.ts";
import { createGateway } from "../server/questions/gateway.ts";
import { createQuestionSync } from "../server/questions/sync.ts";
import { config, fixture, gateway, member, raw, target, ticket, valid } from "./question-fixtures.ts";

test("only the member's live confirmation node overrides local progress and form resolution", async (t) => {
  const store = fixture(t, []);
  const row = { ...raw(), progress: "已解" };
  const task = { task_id: "review", status: 0, assignee: { username: member } };
  let node = "结果确认";
  let checks = 0;
  const source = createGateway(config, undefined, async (_, init) => {
    const { operate, data } = JSON.parse(String(init?.body));
    if (operate === "fields") return Response.json({ data: { widgets: [] } });
    if (operate === "list") return Response.json({ data: data.data_id ? row : [row] });
    checks++;
    return Response.json({ data: { instance_id: target.id, status: 0, tasks: [
      { ...task, task_id: "prior", flow_name: "结果确认", status: 1 },
      { ...task, task_id: "parallel", flow_name: "结果确认", assignee: { username: "another" } },
      { ...task, flow_name: node, title: "示例流程" },
    ] } });
  });
  const sync = createQuestionSync(store, source, new AbortController().signal);
  await sync.reconcile(member, false);
  const board = questionsProcedure.output.parse({ ...store.board(true), kind: "list", revision: 1 });
  assert.ok(board.kind === "list");
  const item = board.questions[0];
  assert.equal(item.status, "已解");
  assert.equal(questionWorkflow(item), "待确认");
  assert.equal(selectQuestions([item], "todo", "", "", "").length, 0);
  store.link(target, "chat_a");
  await sync.reconcile(member, false);
  assert.equal(checks, 1);
  const linked = store.board(true).questions;
  assert.deepEqual(inboxGroups(linked, "recent", 10).map(([label]) => label), ["待确认"]);
  assert.equal(selectQuestions(linked, "working", "", "", "").length, 0);
  node = "问题处理";
  await sync.refresh(target);
  const reopened = store.board(true).questions[0];
  assert.equal(reopened.revision, item.revision);
  assert.equal(questionWorkflow(reopened), "处理中");
  assert.equal(questionWorkflow({ ...reopened, startedAt: null }), "待处理");
  assert.equal(questionWorkflow({ ...item, active: false, outcome: "已提交" }), "已提交");
});

test("one assignee sees every workflow state and only their own actionable tasks", async (t) => {
  const store = fixture(t, []);
  const assigned = ticket();
  const waiting = ticket({ id: "case_02" });
  const closed = ticket({ id: "case_03", flowState: 1, status: "已解" });
  const stopped = ticket({ id: "case_04", flowState: 2 });
  const rejected = ticket({ id: "case_05", flowState: 3 });
  const calls: string[] = [];
  const sync = createQuestionSync(store, gateway({
    async active(id) {
      assert.equal(id, member);
      return [assigned, waiting];
    },
    async task(id) { calls.push(id); return id === waiting.id ? null : { id: "task_01", node: "" }; },
    async history(_id, cursor, since) {
      if (since) return { items: [{ ...closed, updatedAt: closed.updatedAt + 1, title: "已调整标题", revision: "later" }], next: null };
      return cursor ? { items: [stopped, rejected], next: null } : { items: [assigned, waiting, closed], next: closed.id };
    },
  }), new AbortController().signal);
  await sync.reconcile(member, false);
  await sync.reconcile(member, false);
  assert.deepEqual(calls, [assigned.id, waiting.id]);
  await sync.reconcile(member, true);
  assert.equal(calls.length, 4);
  assert.equal(await sync.historyPage(member), true);
  const pending = store.historyPosition(member);
  assert.equal(pending.cursor, closed.id);
  assert.equal(pending.since, null);
  assert.equal(await sync.historyPage(member), false);
  assert.equal(store.historyPosition(member).since, pending.started);
  const board = store.board(true);
  assert.equal(board.questions.length, 5);
  assert.deepEqual(board.questions.filter((item) => item.active).map((item) => item.id), [assigned.id]);
  assert.deepEqual(new Set(board.questions.map((q) => q.outcome)), new Set(["", "待他人处理", "流程已完成", "手动结束", "已否决"]));
  assert.equal(questionsProcedure.output.safeParse({ ...board, kind: "list", revision: 1 }).success, true);
  assert.equal(await sync.historyPage(member), false);
  assert.equal(store.read({ member, id: closed.id }).item.title, "已调整标题");
  assert.equal(store.board(true).questions.length, 5);
  assert.equal(calls.length, 4);
});

test("a failed page cannot retire other tasks or advance the history watermark", async (t) => {
  const store = fixture(t);
  const first = ticket({ id: "closed", flowState: 1 });
  const sync = createQuestionSync(store, gateway({
    async active() { throw new Error("unreachable"); },
    async history(_id, cursor) {
      if (!cursor) return { items: [first], next: first.id };
      throw new Error("offline");
    },
  }), new AbortController().signal);
  await assert.rejects(sync.reconcile(member, true), /unreachable/);
  assert.ok(store.read(target).active);
  await sync.historyPage(member);
  const watermark = store.historyPosition(member);
  await assert.rejects(sync.historyPage(member), /offline/);
  assert.deepEqual(store.historyPosition(member), watermark);
  assert.ok(store.read(target).active);
  assert.equal(store.board(true).questions.length, 2);
});

test("upstream edits, reassignment and re-open preserve drafts and thread identity", async (t) => {
  const store = fixture(t);
  const before = store.read(target).item;
  store.markViewed(target);
  store.link(target, "chat_a");
  store.save(target, before.revision, valid);
  const updated = ticket({ revision: "second", title: "订单提醒已更新" });
  const remote = gateway({ async active() { return [updated]; } });
  const sync = createQuestionSync(store, remote, new AbortController().signal);
  await sync.reconcile(member, false);
  assert.equal(store.read(target).base, before.revision);
  assert.equal(store.read(target).unread, true);
  assert.equal(store.read(target).item.title, updated.title);
  remote.active = async () => [];
  remote.get = async () => ticket({ assignee: "another" });
  await sync.reconcile(member, false);
  assert.equal(store.read(target).outcome, "已转出");
  assert.throws(() => store.requireActive(target), /离开/);
  remote.active = async () => [ticket()];
  await sync.reconcile(member, true);
  assert.deepEqual(store.requireActive(target).form, valid);
  assert.deepEqual(store.context("chat_a"), target);
  store.historyPage(member, [ticket({ flowState: 1 })], Date.now(), null);
  assert.equal(store.read(target).active, true);
});

test("switching profiles restores each history cursor, draft and conversation even with identical ticket IDs", (t) => {
  const store = fixture(t, [ticket(), ticket({ id: "case_02" })]);
  assert.equal(store.link(target, "chat_a"), true);
  assert.equal(store.link(target, "chat_a"), false);
  assert.throws(() => store.link({ ...target, id: "case_02" }, "chat_a"), /不能重复关联/);
  store.save(target, ticket().revision, valid);
  store.historyPage(member, [ticket({ id: "past_a", flowState: 1 })], 1000, null);
  store.historyPage(member, [], 2000, "cursor_a");
  const position = store.historyPosition(member);
  const second = "00002";
  const otherTarget = { member: second, id: target.id };
  const other = ticket({ assignee: second });
  store.apply(second, [other], new Map(), { previous: member });
  assert.throws(() => store.read(target), /已切换/);
  assert.equal(store.context("chat_a"), undefined);
  assert.deepEqual(store.currentThreads(), []);
  assert.deepEqual(store.board(true).linked, []);
  assert.deepEqual(store.linkable(otherTarget, ["chat_a", "free"]), ["free"]);
  assert.equal(store.read(otherTarget).saved, false);
  assert.deepEqual(store.board(true).questions.map((q) => q.id), [target.id]);
  assert.throws(() => store.historyPage(member, [], 3000, null), /已切换/);
  store.historyPage(second, [ticket({ assignee: second, id: "past_b", flowState: 1 })], 3000, null);
  store.save(otherTarget, other.revision, { ...valid, notes: "第二份草稿" });
  assert.throws(() => store.link(otherTarget, "chat_a"), /不能重复关联/);
  store.link(otherTarget, "chat_b");
  assert.throws(() => store.apply(member, [other], new Map(), { previous: second }), /不匹配/);
  assert.deepEqual(store.context("chat_b"), otherTarget);
  store.apply(member, [ticket()], new Map(), { previous: second });
  assert.deepEqual(store.context("chat_a"), target);
  assert.throws(() => store.link(target, "chat_b"), /不能重复关联/);
  assert.equal(store.context("chat_b"), undefined);
  assert.deepEqual(store.historyPosition(member), position);
  assert.deepEqual(store.read(target).form, valid);
  assert.ok(store.board(true).questions.some((q) => q.id === "past_a"));
  assert.ok(!store.board(true).questions.some((q) => q.id === "past_b"));
  assert.deepEqual(store.currentThreads(), ["chat_a"]);
  store.apply(second, [other], new Map(), { previous: member });
  assert.deepEqual(store.context("chat_b"), otherTarget);
  assert.deepEqual(store.currentThreads(), ["chat_b"]);
  assert.equal(store.read(otherTarget).form.notes, "第二份草稿");
  assert.equal(store.historyPosition(second).since, 3000);
  assert.ok(store.board(true).questions.some((q) => q.id === "past_b"));
  assert.ok(store.unlinkDeleted("chat_b"));
  store.apply(member, [ticket()], new Map(), { previous: second });
  assert.deepEqual(store.currentThreads(), ["chat_a"]);
  assert.throws(() => store.apply(member, [], new Map(), { previous: second }), /身份已变更/);
});

test("all records are available and search, status, grouping and filters compose", (t) => {
  const store = fixture(t, [ticket(), ticket({ id: "case_02", priority: "P1" })]);
  store.link(target, "chat_a");
  store.historyPage(member, [ticket({ id: "older", flowState: 1, status: "挂起", serial: "ABCD", updatedAt: new Date(2024, 11, 31).getTime() })], Date.now(), null);
  const items = store.board(true).questions;
  assert.equal(selectQuestions(items, "all", "", "", "").length, 3);
  assert.equal(selectQuestions(items, "history", " abcd ", "", "").length, 1);
  assert.equal(selectQuestions(items, "active", "", "", "").length, 2);
  assert.equal(selectQuestions(items, "all", "", "", "", "已解").length, 0);
  assert.equal(selectQuestions(items, "all", "", "", "", "挂起").length, 1);
  assert.equal(selectQuestions(items, "todo", "测试", "P1", "示例模块").length, 1);
  assert.deepEqual(selectQuestions(items, "working", "订单", "P2", "").map((q) => q.id), [target.id]);
  assert.equal(groupQuestions(items, new Date(2025, 0, 2)).length, 2);
  assert.equal(questionHeading(`示例应用的订单通知没有发送。${"补充信息".repeat(20)}`), "示例应用的订单通知没有发送。");
  assert.equal(Array.from(questionHeading("📋".repeat(90))).length, 65);
});
