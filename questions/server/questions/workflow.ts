import { submissionImages, validateFeedback } from "../../shared/domain/questions.ts";
import type { QuestionMutation, QuestionSource } from "../../shared/schemas/questions.ts";
import type { QuestionStore } from "../store/question-store.ts";
import { QuestionError } from "./config.ts";
import type { QuestionGateway } from "./gateway.ts";

export const staleQuestion = "原单内容或状态已变化，已保留草稿。请核对新内容再提交";

function matchesSaved(item: QuestionSource, action: Extract<QuestionMutation, { action: "submit" }>) {
  for (const key of Object.keys(action.form) as (keyof typeof action.form)[]) {
    if (key === "comment") continue;
    const actual = item.form[key];
    const expected = action.form[key].trim();
    if (key === "duration" ? Number(actual) !== Number(expected) : actual !== expected) return false;
  }
  const images = submissionImages(action);
  return !images.length || item.evidence.length === images.length;
}

// Called only by a user-initiated RPC, under the same lock as refresh & identity changes.
// The remote form write and workflow transition are distinct, non-transactional operations.
export async function performQuestion(
  store: QuestionStore, gateway: QuestionGateway, action: QuestionMutation,
) {
  const current = store.requireActive(action);
  if (current.item.revision !== action.revision) throw new QuestionError(staleQuestion);
  if (action.action === "submit") {
    const problem = validateFeedback(action.form, current.item);
    if (problem) throw new QuestionError(problem);
    store.save(action, action.revision, action.form);
  }
  if (action.action === "transfer" && action.recipient === action.member)
    throw new QuestionError("不能转交给自己");
  if (action.action !== "submit" && !action.comment.trim()) throw new QuestionError("请填写操作意见");

  const item = await gateway.get(action.id);
  const assignment = item && item.flowState === 0 && item.assignee === action.member
    ? await gateway.task(item.id, action.member) : null;
  if (!item || !assignment) {
    store.update(action, item ?? current.item, false);
    throw new QuestionError("工单已结束或转给他人，本次未提交");
  }
  const task = assignment.id;
  if (item.revision !== action.revision) {
    store.update(action, { ...item, currentNode: assignment.node }, true);
    throw new QuestionError(staleQuestion);
  }
  let node: string | undefined;
  if (action.action === "rollback" && action.node !== undefined) {
    const steps = await gateway.timeline(item.id);
    if (!steps.some((step) => step.current && step.id === task) ||
        steps.some((step) => step.current && step.flowId === action.node) ||
        !steps.some((step) => step.flowId === action.node && !step.current && step.finished !== null))
      throw new QuestionError("退回目标不在当前流程的已完成节点中，请刷新后重选");
    node = steps.find(step => step.flowId === action.node)?.node;
  }
  if (action.action !== "submit" && action.files?.length) {
    throw new QuestionError("含意见附件请在原单网页提交");
  }
  let notice = "操作结果待确认，请先刷新或打开原单核对，避免重复提交";
  try {
    if (action.action === "submit") {
      if (submissionImages(action).length || !matchesSaved(item, action)) {
        store.warn(action, "表单更新结果待确认，请先刷新原单");
        await gateway.update(action, item);
      }
      notice = "已请求写入表单，尚未确认流程提交。请核对原单，草稿已保留";
      store.warn(action, notice);
      const saved = await gateway.get(item.id);
      if (!saved || saved.assignee !== action.member || saved.flowState !== 0 ||
          !matchesSaved(saved, action) || saved.description !== item.description) {
        throw new QuestionError("表单回读与预期不一致，已停止流程提交");
      }
      store.update(action, { ...saved, currentNode: assignment.node }, true);
      store.save(action, saved.revision, action.form);
      if ((await gateway.task(item.id, action.member))?.id !== task)
        throw new QuestionError("待办节点已变化，已停止流程提交");
      notice = "表单已更新，流程提交结果待确认。请核对原单，草稿已保留";
    }
    store.warn(action, notice);
    await gateway.finish(action, task);
    if ((await gateway.task(item.id, action.member))?.id === task)
      throw new QuestionError("简道云仍显示原待办，请稍后刷新");
    const outcome = { submit: "已提交", transfer: "已转交", rollback: "已打回" }[action.action];
    store.complete(action, task, outcome, action.action === "submit" ? action.form.comment : action.comment);
    return outcome;
  } catch (error) {
    const message = error instanceof QuestionError ? error.message : "简道云操作未完成";
    if (error instanceof QuestionError && error.denied && !notice.startsWith("表单已更新")) {
      store.warn(action, message);
      throw error;
    }
    const detail = `${message}。${notice}`;
    store.warn(action, detail);
    throw new QuestionError(detail);
  }
}
