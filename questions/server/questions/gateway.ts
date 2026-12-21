import { createHash, randomUUID } from "node:crypto";
import { feedbackDue, feedbackIssues, feedbackKeys, isFeedbackPerson, QUESTION_IMAGE_LIMIT, questionTitle, submissionImages, validateFeedback } from "../../shared/domain/questions.ts";
import { memberCode, type QuestionAction, type OperationFile, type QuestionImage, type QuestionMutation, type QuestionSource } from "../../shared/schemas/questions.ts";
import { creationOptions, formLabels, optionsFor, QuestionError, record, textValue, withMetadata, type Operation, type SourceConfig } from "./config.ts";
import { workflowNode, workflowSteps } from "./timeline.ts";

const operationNames = {
  create: "新建反馈单", list: "工单查询", fields: "表单字段", workflow: "流程查询", update: "表单更新",
  submit: "流程提交", transfer: "转交", rollback: "打回", upload: "附件上传",
};

const asTime = (value: unknown) => typeof value === "number" ? value : Date.parse(textValue(value));
const asUser = (value: unknown) => record(Array.isArray(value) ? value[0] : value);

function files(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const file = record(item);
    const raw = textValue(file.url);
    const url = URL.canParse(raw) ? new URL(raw) : null;
    return {
      name: textValue(file.name) || "附件",
      url: url?.protocol === "https:" && !url.username && !url.password ? url.href : "",
    };
  });
}

export function parseQuestion(config: SourceConfig, data: unknown): QuestionSource {
  const row = record(data);
  const field = (key: keyof SourceConfig["fields"]) => row[config.fields[key] ?? ""];
  const text = (key: keyof SourceConfig["fields"]) => textValue(field(key));
  const id = textValue(row._id);
  const flowState = row.flowState;
  const createdAt = asTime(row.createTime);
  const updatedAt = asTime(row.updateTime ?? row.createTime);
  const dueAt = asTime(field("due"));
  if (!/^[\w-]{1,128}$/.test(id) || typeof flowState !== "number" || !Number.isInteger(flowState) ||
      !Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) throw new QuestionError("工单缺少有效的标识、流程状态或时间");
  const reporter = asUser(field("reporter") ?? row.creator);
  const owner = asUser(field("assignee"));
  const original = field("description");
  const description = typeof original === "string" ? original : textValue(original);
  const serial = text("serial") || id;
  const status = text("status");
  const screenshots = files(field("images"));
  const attachments = [...screenshots, ...files(field("files"))];
  const evidence = files(field("evidence"));
  const origin = new URL(config.origin).origin;
  const form = {
    type: text("type"), analysis: text("analysis"), solution: text("solution"),
    cause: text("cause"), duration: text("duration"), status, notes: text("notes"), comment: "",
    confirmer: textValue(asUser(field("confirmer")).username),
  };
  const snapshot = {
    id, serial, description, title: questionTitle(description, serial), priority: text("priority"),
    module: text("module"), category: text("category"), status, flowState, form,
    createdAt, updatedAt, reporter: textValue(reporter.name) || text("reporter"),
    reporterId: textValue(reporter.username), assistantId: textValue(asUser(field("assistant")).username),
    assignee: textValue(owner.username), name: textValue(owner.name),
    url: `${origin}/dashboard/app/${encodeURIComponent(config.appId)}/form/${encodeURIComponent(config.formId)}/data/${id}/qr_link`,
  };
  // Signed download links may be renewed on each read without a change to the ticket.
  const revision = createHash("sha256").update(JSON.stringify([
    snapshot, attachments.map((file) => file.name), evidence.map((file) => file.name),
  ])).digest("hex");
  return { ...snapshot, attachments, evidence, revision,
    // Reading extra display fields must not invalidate a saved feedback draft.
    creatorId: textValue(asUser(row.creator).username),
    platform: [field("platform")].flat().map(textValue).filter(Boolean).join("、"),
    channel: text("channel"), submodule: text("submodule"),
    ...(Number.isFinite(dueAt) ? { dueAt } : {}),
    product: text("product"), schoolCode: text("schoolCode"), screenshotCount: screenshots.length,
    assistantName: textValue(asUser(field("assistant")).name),
    confirmerName: textValue(asUser(field("confirmer")).name),
  };
}

export function taskFor(data: unknown, id: string, member: string) {
  const instance = record(Array.isArray(data) && data.length === 1 ? data[0] : data);
  if (instance.instance_id !== id || !Array.isArray(instance.tasks) || !Number.isInteger(instance.status))
    throw new QuestionError("无法确认当前流程和待办，请在原单核对");
  if (instance.status !== 0) return null;
  const matched = instance.tasks.map(record).filter((task) =>
    task.status === 0 && (!task.instance_id || task.instance_id === id) &&
    asUser(task.assignee).username === member);
  if (matched.length > 1) throw new QuestionError("当前有多个本人待办，请在简道云选择节点处理");
  const task = matched[0];
  if (!task) return null;
  const taskId = textValue(task.task_id);
  if (!taskId) throw new QuestionError("当前流程缺少待办编号");
  return { id: taskId, node: workflowNode(task) };
}

function verifyImage(image: QuestionImage) {
  const bytes = Buffer.from(image.data, "base64");
  const signature = bytes.subarray(0, 12).toString("hex");
  const matches = {
    "image/png": signature.startsWith("89504e470d0a1a0a"),
    "image/jpeg": signature.startsWith("ffd8ff"),
    "image/gif": signature.startsWith("47494638"),
    "image/webp": signature.startsWith("52494646") && signature.endsWith("57454250"),
  };
  if (!matches[image.type] || bytes.length > QUESTION_IMAGE_LIMIT) throw new QuestionError("请选择有效截图，单张不超过 20 MB");
  return bytes;
}

export function createGateway(initial: SourceConfig, signal?: AbortSignal, send: typeof fetch = fetch) {
  let config = initial;
  let optionWarning = "";
  let metadataUntil = 0;

  async function request(operation: Operation | "upload", payload?: Record<string, unknown>, body?: FormData) {
    const label = operationNames[operation];
    const url = operation === "upload" ? config.uploadEndpoint : config.endpoint;
    if (!url) throw new QuestionError("尚未配置截图上传地址");
    const abort = AbortSignal.timeout(operation === "upload" ? 45_000 : 15_000);
    let response: Response;
    let json: unknown;
    try {
      response = await send(url, {
        method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, abort]) : abort,
        headers: { apikey: config.apiKey, ...(body ? {} : { "Content-Type": "application/json" }) },
        body: body ?? JSON.stringify({
          operate: operation === "upload" ? "" : config.operations[operation],
          appid: config.appId, tableid: config.formId, data: payload,
        }),
      });
      if (response.status === 401 || response.status === 403) {
        throw new QuestionError(`简道云未授权「${label}」或授权已过期（${response.status}）`, true);
      }
      json = await response.json();
    } catch (error) {
      if (error instanceof QuestionError) throw error;
      throw new QuestionError(`简道云${label}未收到有效响应，请检查网络或网关`);
    }
    const envelope = record(Array.isArray(json) && json.length === 1 ? json[0] : json);
    const success = envelope.result === "success" || envelope.result === true;
    if (!response.ok || (envelope.result !== undefined && !success) ||
      (envelope.message && !success && envelope.message !== "success" && envelope.message !== "成功") ||
      (envelope.code !== undefined && ![0, 200].includes(Number(envelope.code))) ||
      (!("data" in envelope) && !success)) {
      throw new QuestionError(`简道云${label}失败，请核对接口权限、字段和流程节点（HTTP ${response.status}）`);
    }
    if (!success && envelope.data == null && operation !== "list")
      throw new QuestionError(`简道云未明确返回${label}结果，请核对原单`);
    return envelope.data;
  }

  // The workflow response used to verify an assignment also contains the timeline.
  // Only display reads can reuse it. Task checks and rollback validation stay fresh.
  const workflows = new Map<string, { until: number; pending: Promise<unknown> }>();
  function workflow(id: string, reuse = false) {
    const recent = workflows.get(id);
    if (reuse && recent && recent.until > Date.now()) return recent.pending;
    const pending = request("workflow", { instance_id: id, tasks_type: 1 });
    workflows.delete(id);
    workflows.set(id, { until: Date.now() + 15_000, pending });
    if (workflows.size > 32) workflows.delete(workflows.keys().next().value ?? "");
    void pending.catch(() => {
      if (workflows.get(id)?.pending === pending) workflows.delete(id);
    });
    return pending;
  }

  function fields() {
    return [...new Set(["_id", "flowState", "createTime", "updateTime", "creator", ...Object.values(config.fields)])];
  }
  async function upload(image: OperationFile, bytes: Buffer, transaction: string) {
    const body = new FormData();
    body.set("appid", config.appId);
    body.set("tableid", config.formId);
    body.set("transaction_id", transaction);
    body.set("file", new Blob([new Uint8Array(bytes)], { type: image.type }), image.name.replace(/[\\/]/g, "_"));
    const response = await request("upload", undefined, body);
    const item = record(Array.isArray(response) && response.length === 1 ? response[0] : undefined);
    if (!textValue(item.key) || item.transaction_id !== transaction) throw new QuestionError("附件上传结果无效，未更新表单");
    return { transaction, key: textValue(item.key) };
  }

  return {
    contacts: initial.contacts ?? [],
    get options() { return optionsFor(config, optionWarning); },

    async metadata() {
      if (Date.now() < metadataUntil) return;
      try {
        config = withMetadata(initial, await request("fields"));
        optionWarning = "";
        metadataUntil = Date.now() + 30 * 60_000;
      } catch (error) {
        optionWarning = error instanceof QuestionError ? error.message : "无法读取字段列表";
        // A restricted key may still read records through the configured field map.
        // Retrying an explicitly denied schema request every minute cannot fix it.
        metadataUntil = Date.now() + (error instanceof QuestionError && error.denied ? 6 * 60 : 5) * 60_000;
      }
    },
    async active(member: string) {
      memberCode.parse(member);
      const rows: QuestionSource[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      const limit = 100;
      for (;;) {
        const result = await request("list", {
          fields: fields(), limit, data_id: cursor,
          filter: { rel: "and", cond: [
            { field: config.fields.assignee, type: "user", method: "eq", value: [member] },
            { field: "flowState", type: "flowstate", method: "eq", value: [0] },
          ] },
        });
        if (!Array.isArray(result) || result.length > limit) throw new QuestionError("简道云分页格式有误，已保留上次同步结果");
        for (const raw of result) {
          const item = parseQuestion(config, raw);
          if (item.assignee !== member || item.flowState !== 0 || seen.has(item.id))
            throw new QuestionError("简道云返回了重复或不符合筛选条件的工单，已保留原列表");
          seen.add(item.id);
          rows.push(item);
          cursor = item.id;
        }
        if (result.length < limit) return rows;
      }
    },
    get feedbackOptions() { return creationOptions(config); },
    async createFeedback(action: Extract<QuestionAction, { action: "createFeedback" }>) {
      const { form, member, screenshots, files = [] } = action;
      const options = creationOptions(config);
      const invalid = feedbackIssues(form, options, screenshots, files.length - screenshots);
      if (invalid.length) throw new QuestionError(invalid.map(issue => issue.message).join("、"));
      if (options.issue) throw new QuestionError(options.issue);
      if (screenshots > files.length || files.slice(0, screenshots).some(file => !file.type.startsWith("image/")) ||
        files.reduce((sum, file) => sum + Buffer.byteLength(file.data, "base64"), 0) > QUESTION_IMAGE_LIMIT)
        throw new QuestionError("请检查截图和附件，合计不超过 20 MB");
      const due = feedbackDue(form.due);
      const data: Record<string, { value: string | string[] }> = {};
      for (const key of feedbackKeys) {
        const name = config.fields[key];
        const value = form[key]?.trim();
        if (!value || !name) continue;
        if (key === "due" && due) {
          data[name] = { value: due.toISOString() };
        } else if (isFeedbackPerson(key)) {
          data[name] = { value: memberCode.parse(form[`${key}Id`]) };
        } else {
          data[name] = { value: key === "platform" ? value.split("、").map(item => item.trim()).filter(Boolean) : value };
        }
      }
      const transaction = randomUUID().replaceAll("-", "");
      for (const [field, group] of [["images", files.slice(0, screenshots)], ["files", files.slice(screenshots)]] as const) {
        const name = config.fields[field];
        if (!name || !group.length) continue;
        const keys: string[] = [];
        for (const file of group) {
          const stored = await upload(file, Buffer.from(file.data, "base64"), transaction);
          keys.push(stored.key);
        }
        data[name] = { value: keys };
      }
      try {
        const response = await request("create", {
          data_creator: member, is_start_workflow: true, is_start_trigger: true, data,
          ...(files.length ? { transaction_id: transaction } : {}),
        });
        const row = record(Array.isArray(response) && response.length === 1 ? response[0] : response);
        const id = textValue(row._id ?? row.data_id);
        if (!/^[\w-]{1,128}$/.test(id)) throw new QuestionError("未收到反馈单编号");
        const created = await this.get(id);
        if (!created || created.creatorId !== member || created.reporterId !== form.reporterId ||
            created.assistantId !== form.assistantId || created.description.trim() !== form.description.trim())
          throw new QuestionError("反馈单回读不一致");
        const check = [];
        if (due && created.dueAt !== due.getTime()) check.push("期望解决时间");
        if (form.assigneeId && created.assignee !== form.assigneeId) check.push("问题负责人");
        if (form.cause && created.form.cause !== form.cause.trim()) check.push("产生原因");
        if (check.length) return `${created.serial}（请核对${check.join("、")}）`;
        return created.serial;
      } catch (err) {
        if (err instanceof QuestionError && err.denied) throw err;
        throw new QuestionError("未能确认提交结果，请先在「我发起的」核对，避免重复提交");
      }
    },
    async initiated(member: string, cursor: string | null) {
      memberCode.parse(member);
      const data = await request("list", {
        fields: fields(), limit: 100, data_id: cursor ?? undefined,
        filter: { rel: "and", cond: [{ field: "creator", type: "user", method: "eq", value: [member] }] },
      });
      if (!Array.isArray(data) || data.length > 100) throw new QuestionError("发起记录分页格式有误");
      let previous = cursor;
      const items = data.map(raw => {
        const item = parseQuestion(config, raw);
        if (item.creatorId !== member || (previous && item.id <= previous))
          throw new QuestionError("发起人或分页顺序不匹配");
        previous = item.id;
        const { id, serial, title, url, priority, module, product, platform, channel, submodule,
          reporter, category, createdAt, updatedAt, revision, status, flowState } = item;
        return { id, serial, title, url, priority, module, product, platform, channel, submodule,
          reporter, reporterId: item.reporterId, assistantId: item.assistantId, assistantName: item.assistantName ?? "",
          assigneeId: item.assignee, assigneeName: item.name,
          category, createdAt, updatedAt, revision, status, flowState,
          active: false, unread: false, startedAt: null, draft: false, threadIds: [],
          outcome: ["待他人处理", "流程已完成", "手动结束", "已否决"][flowState] ?? "流程已结束" };
      });
      return { items, next: data.length === 100 ? previous : null };
    },
    async history(member: string, cursor: string | null, since: number | null) {
      memberCode.parse(member);
      const from = since === null ? null : new Date(since - 120_000).toISOString();
      const data = await request("list", {
        fields: fields(), limit: 100, data_id: cursor ?? undefined,
        filter: { rel: "and", cond: [
          { field: config.fields.assignee, type: "user", method: "eq", value: [member] },
          ...(from ? [{ field: "updateTime", method: "range", value: [from, null] }] : []),
        ] },
      });
      if (!Array.isArray(data) || data.length > 100) throw new QuestionError("处理记录分页格式有误");
      const items: QuestionSource[] = [];
      let previous = cursor;
      for (const raw of data) {
        const item = parseQuestion(config, raw);
        if (item.assignee !== member || (previous && item.id <= previous) || (from && item.updatedAt < Date.parse(from)))
          throw new QuestionError("处理记录的成员、时间或分页顺序不匹配");
        items.push(item);
        previous = item.id;
      }
      return { items, next: items.length === 100 ? previous : null };
    },
    async get(id: string) {
      const data = await request("list", { data_id: id, fields: fields() });
      if (data === null || (data && Object.keys(record(data)).length === 0 && !Array.isArray(data))) return null;
      const item = parseQuestion(config, data);
      if (item.id !== id) throw new QuestionError("工单标识不匹配");
      return item;
    },
    async task(id: string, member: string) {
      return taskFor(await workflow(id), id, member);
    },
    async timeline(id: string, reuse = false) {
      return workflowSteps(await workflow(id, reuse), id);
    },
    async update(action: Extract<QuestionMutation, { action: "submit" }>, source: QuestionSource) {
      const form = action.form;
      const problem = validateFeedback(form, source);
      if (problem) throw new QuestionError(problem);
      if (form.confirmer && !memberCode.safeParse(form.confirmer).success)
        throw new QuestionError("请填写有效的确认人成员编号");
      if ((config.types.length && !config.types.includes(form.type)) ||
          (form.cause && config.causes.length && !config.causes.includes(form.cause)))
        throw new QuestionError("问题类型或产生原因已变更，请重新选择");
      const values: Record<string, { value: string | number | string[] | null }> = {};
      for (const key of Object.keys(formLabels) as (keyof typeof formLabels)[]) {
        if (key === "evidence") continue;
        const name = config.fields[key];
        const value = form[key].trim();
        if (!value && !source.form[key]) continue;
        if (!name) throw new QuestionError(`缺少「${formLabels[key]}」的字段映射，未更新表单`);
        values[name] = { value: key === "duration" ? Number(value) : value || null };
      }
      let transaction: string | undefined;
      const images = submissionImages(action);
      if (images.length) {
        if (!config.fields.evidence) throw new QuestionError("缺少佐证截图字段映射");
        if (source.evidence.length && !action.replace) throw new QuestionError("原单已有佐证截图，请确认是否覆盖");
        const verified = images.map(image => ({ image, bytes: verifyImage(image) }));
        transaction = randomUUID().replaceAll("-", "");
        const keys: string[] = [];
        for (const { image, bytes } of verified) {
          const stored = await upload(image, bytes, transaction);
          keys.push(stored.key);
        }
        values[config.fields.evidence] = { value: keys };
      }
      await request("update", { data_id: action.id, data: values, transaction_id: transaction });
    },
    async finish(action: QuestionMutation, taskId: string) {
      if (action.action !== "submit" && action.files?.length) throw new QuestionError("请在简道云网页提交意见附件");
      const comment = action.action === "submit" ? action.form.comment : action.comment;
      workflows.delete(action.id);
      await request(action.action, {
        username: action.member, instance_id: action.id, task_id: taskId, comment,
        ...(action.action === "transfer" ? { transfer_username: action.recipient } : {}),
        ...(action.action === "rollback" && action.node !== undefined ? { flow_id: action.node } : {}),
      });
    },
  };
}
export type QuestionGateway = ReturnType<typeof createGateway>;
