import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import {DatabaseSync as Database} from "node:sqlite";
import { emptyFeedback } from "../shared/domain/questions.ts";
import type { QuestionDraft, QuestionSource } from "../shared/schemas/questions.ts";
import { QUESTION_MIGRATION, QUESTION_ARRIVAL_MIGRATION, createQuestionStore } from "../server/store/question-store.ts";
import { optionsFor, type SourceConfig } from "../server/questions/config.ts";
import { parseQuestion, type QuestionGateway } from "../server/questions/gateway.ts";

export const member = "00001";
export const target = { member, id: "case_01" };

export const config: SourceConfig = {
  endpoint: "https://gateway.example.org/records", origin: "https://forms.example.org",
  uploadEndpoint: "https://gateway.example.org/upload",
  appId: "sample", formId: "questions", apiKey: randomUUID(),
  operations: {
    create: "add", list: "list", fields: "fields", workflow: "workflow", update: "update", submit: "submit",
    transfer: "transfer", rollback: "rollback",
  },
  fields: {
    serial: "serial", description: "details", assignee: "owner", priority: "level",
    module: "section", reporter: "author", assistant: "helper",
    images: "images", files: "files", type: "type", analysis: "analysis", solution: "solution",
    duration: "hours", cause: "cause", confirmer: "reviewer", status: "progress",
    evidence: "proof", notes: "notes",
  },
  types: ["功能异常", "操作咨询"], causes: ["配置错误", "程序缺陷"],
};

export const valid: QuestionDraft = {
  ...emptyFeedback(), type: "功能异常", status: "已解待确认",
  analysis: "示例设置不正确", solution: "已修正示例设置", cause: "配置错误",
  duration: "0.5", notes: "已核对", comment: "请确认",
};

export function raw(id = target.id, flowState = 0, owner = member) {
  return {
    _id: id, flowState, serial: id.toUpperCase(), details: "示例订单通知丢失", level: "P2", section: "示例模块",
    owner: { username: owner, name: "示例" }, author: { username: "reporter", name: "测试" },
    helper: { username: "helper" }, createTime: "2025-01-01T01:02:03Z", updateTime: "2025-01-02T01:02:03Z",
  };
}

export function ticket(overrides: Partial<QuestionSource> = {}): QuestionSource {
  return { ...parseQuestion(config, raw()), ...overrides };
}

export function fixture(t: TestContext, items: QuestionSource[] = [ticket()]) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(QUESTION_MIGRATION);
  db.exec(QUESTION_ARRIVAL_MIGRATION);
  const store = createQuestionStore(db);
  store.initialize(member);
  store.apply(member, items, new Map());
  return store;
}

export function gateway(overrides: Partial<QuestionGateway> = {}): QuestionGateway {
  return {
    contacts: [], options: optionsFor(config),
    async metadata() {},
    async active() { return [ticket()]; },
    feedbackOptions: { issue: "", required: [], unavailable: [], causes: [] },
    async createFeedback() { throw new Error("unexpected creation"); },
    async initiated() { return { items: [], next: null }; },
    async history() { return { items: [], next: null }; },
    async get(id) { return ticket({ id }); },
    async task() { return { id: "task_01", node: "" }; },
    async timeline() { return []; },
    async update() { throw new Error("unexpected form write"); },
    async finish() { throw new Error("unexpected workflow transition"); },
    ...overrides,
  };
}
