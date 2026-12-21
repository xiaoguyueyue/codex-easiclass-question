import { withServer, type Send } from "./connection.ts";
export { withServer };
import { basename } from "node:path";
import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { redact } from "./analysis.ts";

import { promisify } from "node:util";
import { execFile } from "node:child_process";

type Thread = {
  id: string;
  name: string | null;
  preview: string;
  cwd: string;
  parentThreadId: string | null;
  createdAt: number;
};
type Page = { data: Thread[]; nextCursor: string | null };
export async function listThreads(ids?: string[]) {
  return withServer((send) => history(send, ids));
}
async function history(send: Send, ids?: string[]) {
  let cursor: string | null = null;
  const result: Thread[] = [];
  do {
    const page: Page = await send("thread/list", {
      currentAccountOnly: true,
      limit: 100,
      modelProviders: [],
      archived: false,
      sortKey: "updated_at",
      useStateDbOnly: true,
      sourceKinds: ["vscode", "appServer", "cli"],
      cursor,
      ...(ids ? { includedThreadIds: ids } : {}),
    });
    result.push(...page.data.filter((t) => !t.parentThreadId));
    cursor = page.nextCursor;
  } while (cursor && result.length < 500 && !ids);
  return result.slice(0, 500);
}
type Project = { id: string; name: string; roots: { path: string }[] };
async function catalog(send: Send) {
  let cursor: string | null = null;
  const projects: Project[] = [];
  do {
    const page: { data: Project[]; nextCursor: string | null } = await send(
      "project/list",
      { cursor, limit: 100 },
    ).catch(() => ({ data: [], nextCursor: null }));
    projects.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return projects;
}
export async function checkWorkspace(path: string) {
  if (
    !path.startsWith("/") ||
    !(await stat(path).catch(() => null))?.isDirectory()
  )
    throw Error("请选择本机已有的项目目录");
}
export async function prepareThread(workspace: string, serial: string) {
  await checkWorkspace(workspace);
  return withServer(async (send) => {
    const projects = await catalog(send);
    const project = projects.find((p) =>
      p.roots.some((r) => r.path === workspace),
    );
    const r = await send("thread/start", {
      cwd: workspace,
      projectId: project?.id,
      sandbox: "read-only",
      approvalPolicy: "on-request",
      historyMode: "paginated",
    });
    if (r.sandbox?.type !== "readOnly" || r.approvalPolicy !== "on-request")
      throw Error("Codex 未采用只读设置，已停止创建分析");
    const threadId: string = r.thread.id;
    await send("thread/name/set", {
      threadId,
      name: redact(serial).slice(0, 80) + " 故障原因分析与排查建议",
    });
    await send("thread/settings/update", {
      threadId,
      approvalPolicy: "on-request",
      sandboxPolicy: r.sandbox,
    });
    return threadId;
  });
}

// Use a separate, detached client: resuming here would start processing the
// queue in our short-lived process instead of the desktop that owns approvals.
export async function queueAnalysis(threadId: string, text: string) {
  await withServer(async (send) => {
    const clientUserMessageId = randomUUID();
    const result = await send("thread/queue/add", {
      threadId,
      clientUserMessageId,
      input: [{ type: "text", text, text_elements: [] }],
    });
    if (result.queuedSubmission?.clientUserMessageId !== clientUserMessageId)
      throw Error("未确认首条消息是否已排队");
  });
}
export async function directory(threads?: Thread[]) {
  return withServer(async (send) => {
    const projects = await catalog(send);
    const recent = threads ?? (await history(send));
    const paths = new Map<string, string>();
    for (const p of projects)
      for (const { path } of p.roots) paths.set(path, p.name || basename(path));
    for (const t of recent)
      if (t.cwd?.startsWith("/") && !paths.has(t.cwd))
        paths.set(t.cwd, basename(t.cwd));
    return {
      threads: recent.map((t) => ({
        id: t.id,
        title: redact(t.name || t.preview || t.id).slice(0, 80),
        workspace: t.cwd,
      })),
      workspaces: Array.from(paths, ([id, title]) => ({
        id,
        title: title + " · " + id,
      })),
    };
  });
}
export function nativeLinks(id: string, wake = false) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    throw Error("会话 ID 无效");
  const root = "codex://threads/";
  return wake ? [root + "wake/" + id, root + id] : [root + id];
}
export async function openCodex(id: string, wake = false) {
  await promisify(execFile)("/usr/bin/open", [
    "-a",
    "/Applications/ChatGPT.app",
    ...nativeLinks(id, wake),
  ]);
}
// Empty named threads do not appear in the normal history until their first turn.
export function readThread(threadId: string): Promise<Thread> {
  return withServer(
    async (send) =>
      (await send("thread/read", { threadId, includeTurns: false })).thread,
  );
}
