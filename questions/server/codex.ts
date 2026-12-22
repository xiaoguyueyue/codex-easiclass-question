import { withServer, type Send } from "./connection.ts";
export { withServer };
import { basename } from "node:path";
import { stat } from "node:fs/promises";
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
export function nativeThread(id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    throw Error("会话 ID 无效");
  return "codex://threads/" + id;
}
// The new-thread route selects a project and fills the composer. Never enqueue
// a turn or create a placeholder thread: the user may edit or discard the draft.
export async function nativeDraft(workspace: string, text: string) {
  const url = new URL("codex://threads/new");
  if (workspace) {
    await checkWorkspace(workspace);
    url.searchParams.set("path", workspace);
  }
  url.searchParams.set("prompt", text);
  return url.href;
}
export async function openCodex(url: string) {
  try {
    await promisify(execFile)("/usr/bin/open", [
      "-a",
      "/Applications/ChatGPT.app",
      url,
    ]);
  } catch {
    // execFile errors include command arguments, which may contain private text.
    throw Error("未能打开 Codex，请确认客户端已安装或手动复制预览内容");
  }
}
export function readThread(threadId: string): Promise<Thread> {
  return withServer(
    async (send) =>
      (await send("thread/read", { threadId, includeTurns: false })).thread,
  );
}
