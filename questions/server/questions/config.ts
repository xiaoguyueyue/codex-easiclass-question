import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { feedbackKeys, feedbackLabels, requiredFeedbackField } from "../../shared/domain/questions.ts";
import { memberCode, type QuestionOptions } from "../../shared/schemas/questions.ts";

const secureUrl = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = new URL(value);
  return !url.password && !url.username && !url.search && !url.hash;
});
const code = z.string().trim().min(1).max(128);
const field = code.regex(/^[\w.-]+$/);
export const configSchema = z.object({
  endpoint: secureUrl, origin: secureUrl, uploadEndpoint: secureUrl.optional(),
  appId: code, formId: code, apiKey: z.string().min(1),
  operations: z.object({
    create: code.default("add"), list: code, fields: code, workflow: code, update: code, submit: code, transfer: code, rollback: code,
  }),
  fields: z.object({
    serial: field, description: field, assignee: field, priority: field, module: field,
    due: field.optional(), platform: field.optional(), channel: field.optional(), submodule: field.optional(),
    product: field.optional(), category: field.optional(), schoolCode: field.optional(),
    reporter: field.optional(), assistant: field.optional(),
    images: field.optional(), files: field.optional(), type: field.optional(),
    analysis: field.optional(), solution: field.optional(), duration: field.optional(),
    cause: field.optional(), confirmer: field.optional(), status: field.optional(),
    evidence: field.optional(), notes: field.optional(),
  }),
  requiredOnCreate: z.array(field).optional(),
  contacts: z.array(z.object({ member: memberCode, name: code })).optional(),
  types: z.array(code).default([]), causes: z.array(code).default([]),
});
export type SourceConfig = z.infer<typeof configSchema>;
export type FieldMap = SourceConfig["fields"];
export type Operation = keyof SourceConfig["operations"];

export class QuestionError extends Error {
  readonly denied: boolean;
  constructor(message: string, denied = false) {
    super(message);
    this.denied = denied;
  }
}

export function readQuestionConfig(directory: string): SourceConfig | null {
  const filename = join(directory, "question.json");
  try {
    const info = statSync(filename);
    if (process.platform !== "win32" && (info.mode & 0o077)) {
      throw new QuestionError("请将 Question 私有配置的权限设为 0600");
    }
    const config = configSchema.safeParse(JSON.parse(readFileSync(filename, "utf8")));
    if (config.success) return config.data;
  } catch (error) {
    if (error instanceof QuestionError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  throw new QuestionError("无法读取 Question 私有配置，请检查网关、操作和表单字段");
}

export const formLabels = {
  type: "问题类型", analysis: "问题分析", solution: "解决方案", cause: "产生原因",
  duration: "解决耗时", confirmer: "确认人", status: "解决状态", evidence: "佐证截图", notes: "结果备注",
} as const;
const readLabels = {
  ...formLabels, ...feedbackLabels, images: "问题截图", files: "问题附件",
} as const;

export function creationOptions(config: SourceConfig) {
  const required = [...new Set([...feedbackKeys.filter(requiredFeedbackField), ...config.requiredOnCreate ?? []])];
  const unavailable = [...feedbackKeys, "images", "files"].filter(key =>
    !config.fields[key as keyof FieldMap] || ((key === "images" || key === "files") && !config.uploadEndpoint));
  const missing = required.filter(key => unavailable.includes(key) || !(key in readLabels))
    .map(key => readLabels[key as keyof typeof readLabels] ?? key);
  const issue = missing.length ? `缺少必填字段配置「${missing.join("、")}」` : "";
  return { required, unavailable, issue, causes: config.causes };
}

export const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const textValue = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
export function optionsFor(config: SourceConfig, warning = ""): QuestionOptions {
  const missing = (["type", "analysis", "solution", "duration", "status"] as const)
    .filter((key) => !config.fields[key]).map((key) => formLabels[key]);
  return {
    types: config.types, causes: config.causes, missing, warning,
    upload: !!(config.uploadEndpoint && config.fields.evidence),
  };
}

// Resolve exact, unambiguous labels only. Explicit private field IDs always win.
export function withMetadata(config: SourceConfig, data: unknown): SourceConfig {
  const root = record(data);
  const rows = Array.isArray(data) ? data : root.widgets ?? root.fields;
  if (!Array.isArray(rows)) throw new QuestionError("简道云未返回表单字段");
  const fields = { ...config.fields };
  const next = { ...config, fields, requiredOnCreate: [...config.requiredOnCreate ?? []] };
  for (const key of Object.keys(readLabels) as (keyof typeof readLabels)[]) {
    const matches = rows.map(record).filter((row) => fields[key]
      ? row.name === fields[key] || row.alias === fields[key]
      : textValue(row.label).replace(/[\s*＊]/g, "") === readLabels[key]);
    const row = matches.length === 1 ? matches[0] : undefined;
    if (!row) continue;
    if (row.required === true && (key in feedbackLabels || key === "images" || key === "files"))
      next.requiredOnCreate.push(key);
    const name = field.safeParse(row.name);
    if (!fields[key] && name.success) fields[key] = name.data;
    if ((key === "type" || key === "cause") && Array.isArray(row.items)) {
      const options = row.items.map((item) => textValue(record(item).value ?? record(item).text ?? item)).filter(Boolean);
      if (options.length) next[key === "type" ? "types" : "causes"] = [...new Set(options)];
    }
  }
  return next;
}
