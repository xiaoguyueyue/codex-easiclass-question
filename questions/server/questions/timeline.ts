import type { QuestionStep } from "../../shared/schemas/questions.ts";
import { QuestionError, record, textValue } from "./config.ts";

const actions = new Map(Object.entries({
  forward: "提交", revoke: "撤回", transfer: "转交", back: "回退", close: "关闭", reject: "否决",
  auto_approve: "去重审批", activate: "激活", auto_forward: "超时自动提交", auto_back: "超时自动回退",
  batch_forward: "批量提交", batch_transfer: "批量调整负责人", sign_before: "前加签",
  sign_after: "后加签", sign_parallel: "并加签", invoke_plugin: "插件执行",
}));
const states = new Map([[0, "处理中"], [1, "已完成"], [2, "手动结束"], [4, "已激活"], [5, "已暂停"]]);

function timestamp(value: unknown) {
  const time = typeof value === "number" ? value : Date.parse(textValue(value));
  return Number.isFinite(time) ? time : null;
}

export function workflowNode(task: Record<string, unknown>) {
  return textValue(task.flow_name) || textValue(task.title);
}

export function workflowSteps(data: unknown, id: string): QuestionStep[] {
  const instance = record(Array.isArray(data) && data.length === 1 ? data[0] : data);
  if (instance.instance_id !== id || !Array.isArray(instance.tasks))
    throw new QuestionError("流程动态与当前工单不匹配");
  const steps: QuestionStep[] = [];
  for (const row of instance.tasks) {
    const task = record(row);
    if (task.instance_id && task.instance_id !== id) throw new QuestionError("流程节点与当前工单不匹配");
    const user = record(Array.isArray(task.assignee) ? task.assignee[0] : task.assignee);
    const actor = textValue(user.name) || textValue(user.username);
    const node = workflowNode(task) || "流程节点";
    const key = textValue(task.task_id) || String(steps.length);
    const started = timestamp(task.create_time);
    const finished = timestamp(task.finish_time);
    const current = instance.status === 0 && task.status === 0 && finished === null;
    const finish = textValue(task.finish_action);
    const action = finish ? actions.get(finish) ?? finish : states.get(Number(task.status)) ?? "未知状态";
    // A withdrawal can create a fresh task, followed later by a separate submission.
    if (task.create_action === "revoke" && !steps.some((step) =>
      step.node === node && step.finished === started && step.action === "撤回")) {
      steps.push({ id: `${key}:revoke`, node, actor: "", current: false, action: "撤回", started: null, finished: started });
    }
    const flowId = task.flow_id;
    steps.push({ id: key, node, actor, action, current, started, finished,
      actorId: textValue(user.username),
      ...(typeof flowId === "number" && Number.isSafeInteger(flowId) && flowId >= 0 ? { flowId } : {}),
    });
  }
  const at = (step: QuestionStep) => step.finished ?? step.started ?? 0;
  return steps.reverse().sort((a, b) => Number(b.current) - Number(a.current) || at(b) - at(a));
}
