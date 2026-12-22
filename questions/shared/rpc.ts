import { z } from "zod";
import {
  questionsProcedure,
  memberCode,
  questionChatTarget,
} from "./schemas/questions.ts";
import { QUESTION_PROMPT_LIMIT } from "./domain/questions.ts";
const path = z
  .string()
  .trim()
  .max(4096)
  .refine(
    (v) => !v || (v.startsWith("/") && !v.includes("\0")),
    "请填写绝对路径",
  );
export const preferences = z.object({
  workspace: path,
  context: z.string().trim().max(QUESTION_PROMPT_LIMIT),
  firstMessage: z.string().trim().min(1).max(QUESTION_PROMPT_LIMIT),
});
const extra = z.discriminatedUnion("action", [
  z.object({ action: z.literal("directory"), refresh: z.boolean().optional() }),
  z.object({ action: z.literal("preferences") }),
  z.object({
    action: z.literal("savePreferences"),
    member: memberCode,
    settings: preferences,
  }),
  z.object({ action: z.literal("index") }),
  z.object({ action: z.literal("navigate"), member: memberCode, id: z.uuid() }),
  z.object({ action: z.literal("drafts"), member: memberCode }),
  z.object({
    action: z.literal("draft"),
    member: memberCode,
    key: z.string().regex(/^\d{1,30}$/),
    value: z.string().max(100000).nullable(),
  }),
  questionChatTarget.extend({ action: z.literal("analysisPreview") }),
  questionChatTarget
    .extend({
      action: z.literal("prefill"),
      workspace: path,
      preview: z.string().length(64).optional(),
    })
    .strict(),
]);
export const input = z.union([extra, questionsProcedure.input]);
export type Input = z.infer<typeof input>;
