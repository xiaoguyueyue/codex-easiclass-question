import { z } from "zod";
import { MAX_EVIDENCE_IMAGES, QUESTION_IMAGE_LIMIT } from "../domain/questions.ts";

const id = z.string().min(1).max(160);
export const memberCode = z.string().trim().min(1).max(128).regex(/^[\w.@+-]+$/, "请填写成员编号");
const target = { member: memberCode, id };
const threadId = id;
const profile = z.object({ member: memberCode, name: z.string() });
export type QuestionProfile = z.infer<typeof profile>;
const workflowStep = z.object({
  comment: z.string().optional(), flowId: z.number().int().nonnegative().optional(), actorId: z.string().optional(),
  id: z.string(), node: z.string(), actor: z.string(), action: z.string(), current: z.boolean(),
  started: z.number().nullable(), finished: z.number().nullable(),
});
export type QuestionStep = z.infer<typeof workflowStep>;
export const questionChatTarget = z.object(target);
const text = z.string().max(20_000);
export const questionDraft = z.object({
  type: z.string().max(256), analysis: text, solution: text, cause: z.string().max(256),
  duration: z.string().max(24), confirmer: z.string().max(128), status: z.string().max(32),
  notes: text, comment: text,
});
const attachment = z.object({ name: z.string(), url: z.string() });
const basic = z.object({
  id, serial: z.string(), title: z.string(), url: z.string(), priority: z.string(), module: z.string(),
  product: z.string().optional(), platform: z.string().optional(), channel: z.string().optional(), submodule: z.string().optional(),
  reporter: z.string(), createdAt: z.number(), updatedAt: z.number(), revision: id, status: z.string(),
  currentNode: z.string().optional(),
});
export const questionSource = basic.extend({
  dueAt: z.number().optional(),
  schoolCode: z.string().optional(), screenshotCount: z.number().int().nonnegative().optional(),
  assistantName: z.string().optional(), confirmerName: z.string().optional(),
  description: z.string(), assignee: z.string(), name: z.string(), category: z.string(),
  creatorId: z.string().optional(), reporterId: z.string(), assistantId: z.string(), attachments: z.array(attachment),
  evidence: z.array(attachment), form: questionDraft, flowState: z.number().int(),
});
const summary = basic.extend({
  assistantId: z.string().optional(), assistantName: z.string().optional(), reporterId: z.string().optional(),
  assigneeId: z.string().optional(), assigneeName: z.string().optional(),
  category: z.string().optional(),
  flowState: z.number().int().optional(),
  active: z.boolean(), unread: z.boolean(), startedAt: z.number().nullable(),
  outcome: z.string(), threadIds: z.array(threadId), draft: z.boolean(),
});
const board = z.object({
  configured: z.boolean(), member: z.string(), name: z.string(), syncedAt: z.number().nullable(),
  historyAt: z.number().nullable(),
  error: z.string(), questions: z.array(summary), linked: z.array(threadId),
});
const formOptions = z.object({
  types: z.array(z.string()), causes: z.array(z.string()), missing: z.array(z.string()),
  upload: z.boolean(), warning: z.string(),
});
const detail = z.object({
  item: questionSource, active: z.boolean(), outcome: z.string(), startedAt: z.number().nullable(),
  form: questionDraft, base: z.string(), saved: z.boolean(), options: formOptions,
  generating: z.boolean(), generationError: z.string(), warning: z.string(),
});
const image = z.object({
  name: z.string().max(255), type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  data: z.base64().max(4 * Math.ceil(QUESTION_IMAGE_LIMIT / 3)),
});
const operationFile = z.object({
  name: z.string().trim().min(1).max(255).regex(/^[^/\\\p{Cc}]+$/u),
  type: z.string().max(150).regex(/^[a-zA-Z0-9.+/-]*$/),
  data: z.base64().min(4).max(4 * Math.ceil(QUESTION_IMAGE_LIMIT / 3)),
});
export type OperationFile = z.infer<typeof operationFile>;
const files = z.array(operationFile).max(10).refine((items) =>
  items.reduce((total, file) => total + file.data.length, 0) <= 4 * (Math.ceil(QUESTION_IMAGE_LIMIT / 3) + 9),
  "附件合计不能超过 20 MB").optional();
const versioned = { ...target, revision: id };
export const feedbackPerson = z.enum(["reporter", "assistant", "assignee", "confirmer"]);
export type FeedbackPerson = z.infer<typeof feedbackPerson>;
export const newFeedback = z.object({
  reporterId: memberCode.optional(), assistantId: memberCode.optional(), confirmerId: memberCode.optional(),
  assigneeId: memberCode.optional(), assignee: z.string().max(128).optional(), cause: z.string().max(256).optional(),
  description: text, priority: z.string().max(64), reporter: z.string().max(128),
  channel: id.or(z.literal("")), product: z.string().max(256), platform: z.string().max(256),
  module: z.string().max(256), submodule: z.string().max(256), category: z.string().max(256),
  schoolCode: z.string().max(256), assistant: z.string().max(128), confirmer: z.string().max(128),
  due: z.string().max(32),
});
export type NewFeedback = z.infer<typeof newFeedback>;
const feedbackOptions = z.object({
  issue: z.string(), unavailable: z.array(z.string()), required: z.array(z.string()),
  causes: z.array(z.string()),
});
export type FeedbackOptions = z.infer<typeof feedbackOptions>;
export const questionsProcedure = {
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("list") }),
    z.object({ action: z.literal("initiated"), member: memberCode, cursor: id.nullable() }),
    z.object({ action: z.literal("initiatedDetail"), ...target }),
    z.object({ action: z.literal("feedbackOptions"), member: memberCode }),
    z.object({ action: z.literal("createFeedback"), member: memberCode, draftId: id, form: newFeedback, files, screenshots: z.number().int().min(0).max(10) }),
    z.object({ action: z.literal("acknowledge"), member: memberCode, ids: z.array(id) }),
    z.object({ action: z.literal("profiles") }),
    z.object({ action: z.literal("sync"), member: memberCode }),
    z.object({ action: z.literal("identify"), previous: z.string(), member: memberCode }),
    z.object({ action: z.literal("linkable"), ...target, threadIds: z.array(threadId) }),
    z.object({ action: z.literal("open"), ...target, refresh: z.boolean() }),
    z.object({ action: z.literal("contacts"), member: memberCode, id: id.optional() }),
    z.object({ action: z.literal("timeline"), force: z.boolean().optional(), ...target }),
    z.object({ action: z.literal("link"), ...target, threadId }),
    z.object({ action: z.literal("unlink"), ...target, threadId }),
    z.object({ action: z.literal("save"), ...versioned, form: questionDraft }),
    z.object({
      action: z.literal("submit"), ...versioned, form: questionDraft, replace: z.boolean(),
      images: z.array(image).min(1).max(MAX_EVIDENCE_IMAGES).optional(), image: image.optional(),
    }).refine(value => !(value.images && value.image), "请勿重复指定佐证截图"),
    z.object({ action: z.literal("transfer"), ...versioned, recipient: memberCode, recipientName: z.string().trim().max(128).optional(), browserThread: threadId.optional(), files, comment: text }),
    z.object({ action: z.literal("rollback"), ...versioned, node: z.number().int().nonnegative().optional(), browserThread: threadId.optional(), files, comment: text }),
  ]),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("feedbackOptions"), options: feedbackOptions }),
    z.object({ kind: z.literal("initiated"), items: z.array(summary), next: id.nullable() }),
    z.object({ kind: z.literal("initiatedDetail"), item: questionSource, steps: z.array(workflowStep), warning: z.string() }),
    board.extend({ kind: z.literal("list"), revision: z.number() }),
    z.object({ kind: z.literal("profiles"), profiles: z.array(profile) }),
    z.object({ kind: z.literal("linkable"), threadIds: z.array(threadId) }),
    z.object({ kind: z.literal("contacts"), members: z.array(profile) }),
    z.object({ kind: z.literal("timeline"), steps: z.array(workflowStep) }),
    detail.extend({ kind: z.literal("detail") }),
    z.object({ kind: z.literal("ok"), message: z.string() }),
  ]),
};
export type QuestionDraft = z.infer<typeof questionDraft>;
export type QuestionSource = z.infer<typeof questionSource>;
export type QuestionSummary = z.infer<typeof summary>;
export type QuestionBoard = z.infer<typeof board>;
export type QuestionDetail = z.infer<typeof detail>;
export type QuestionOptions = z.infer<typeof formOptions>;
export type QuestionTarget = z.infer<typeof questionChatTarget>;
export type QuestionAction = z.infer<typeof questionsProcedure.input>;
export type QuestionMutation = Extract<QuestionAction, { action: "submit" | "transfer" | "rollback" }>;
export type QuestionImage = z.infer<typeof image>;