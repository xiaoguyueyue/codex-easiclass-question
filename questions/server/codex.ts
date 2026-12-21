import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { basename } from "node:path";
import { stat } from "node:fs/promises";
import type { Input } from "../shared/rpc.ts";
type Send = (method: string, params: object) => Promise<any>;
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
const binary =
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
// Use the installed app's account-scoped index. Do not read or edit session files.
export async function withServer<T>(fn: (send: Send) => Promise<T>) {
  const child = spawn(binary, ["app-server"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  const lines = createInterface({ input: child.stdout });
  const iter = lines[Symbol.asyncIterator]();
  const timeout = setTimeout(() => child.kill(), 16000);
  let id = 0;
  child.stdin.on("error", () => {});
  child.on("error", () => lines.close());
  function write(msg: object) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }
  async function send(method: string, params: object) {
    write({ method, params, id: ++id });
    for (;;) {
      const line = await iter.next();
      if (line.done) throw Error("Codex 会话服务未响应");
      const r = JSON.parse(line.value);
      if (r.id !== id) continue;
      if (r.error) throw Error("Codex: " + r.error.message);
      return r.result;
    }
  }
  try {
    await send("initialize", {
      clientInfo: { name: "questions_inbox", version: "1.1.0" },
      capabilities: { experimentalApi: true },
    });
    write({ method: "initialized" });
    return await fn(send);
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    lines.close();
    const grace = setTimeout(() => child.kill(), 3000);
    grace.unref();
    await closed;
    clearTimeout(grace);
  }
}
export async function listThreads(ids?: string[]) {
  return withServer(async (send) => {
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
  });
}
type Model = {
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
  defaultReasoningEffort: string;
};
type Project = { id: string; name: string; roots: { path: string }[] };
async function catalog(send: Send) {
  const models: Model[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: Model[]; nextCursor: string | null } = await send(
      "model/list",
      { cursor },
    );
    models.push(...page.data.filter((m) => !m.hidden));
    cursor = page.nextCursor;
  } while (cursor);
  const projects: Project[] = [];
  do {
    const page: { data: Project[]; nextCursor: string | null } = await send(
      "project/list",
      { cursor, limit: 100 },
    ).catch(() => ({ data: [], nextCursor: null }));
    projects.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  return {
    projects,
    models: models.map((m) => ({
      id: m.model,
      title: m.displayName || m.model,
      isDefault: m.isDefault,
      efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
      effort: m.defaultReasoningEffort,
    })),
  };
}
export async function checkWorkspace(path: string) {
  if (
    !path.startsWith("/") ||
    !(await stat(path).catch(() => null))?.isDirectory()
  )
    throw Error("请选择本机已有的项目目录");
}
export async function createThread(
  a: Extract<Input, { action: "spawn" }>,
  serial: string,
) {
  if (a.sandbox === "danger-full-access" && !a.confirmFullAccess)
    throw Error("请先确认完全访问权限");
  await checkWorkspace(a.workspace);
  const threadId = await withServer(async (send) => {
    const { models, projects } = await catalog(send);
    const model = models.find((m) => m.id === a.model);
    if (!model || (a.effort && !model.efforts.includes(a.effort)))
      throw Error("模型或推理强度不可用，请刷新");
    const project = projects.find((p) =>
      p.roots.some((r) => r.path === a.workspace),
    );
    const r = await send("thread/start", {
      cwd: a.workspace,
      projectId: project?.id,
      model: a.model,
      sandbox: a.sandbox,
      approvalPolicy: "on-request",
      historyMode: "paginated",
      config: a.effort ? { model_reasoning_effort: a.effort } : undefined,
    });
    const expected = {
      "read-only": "readOnly",
      "workspace-write": "workspaceWrite",
      "danger-full-access": "dangerFullAccess",
    }[a.sandbox];
    if (
      r.approvalPolicy !== "on-request" ||
      r.sandbox?.type !== expected ||
      r.model !== a.model ||
      (a.effort && r.reasoningEffort !== a.effort)
    )
      throw Error("Codex 未采用所选会话配置，已停止打开");
    const threadId: string = r.thread.id;
    await send("thread/name/set", {
      threadId,
      name: (serial.trim() + " 故障原因分析与排查建议").trim(),
    });
    // Materialize overrides for the separate desktop process. thread/start alone
    // only sets these defaults in the current app-server process.
    await send("thread/settings/update", {
      threadId,
      model: a.model,
      effort: a.effort,
      approvalPolicy: "on-request",
      sandboxPolicy: r.sandbox,
    });
    return threadId;
  });
  // A fresh client can narrow permissions in an untrusted project. Never alter trust.
  const resumed = await withServer((send) =>
    send("thread/resume", { threadId }),
  );
  const effective = resumed.sandbox?.type;
  const expected = {
    "read-only": "readOnly",
    "workspace-write": "workspaceWrite",
    "danger-full-access": "dangerFullAccess",
  }[a.sandbox];
  if (effective !== expected && effective !== "readOnly")
    throw Error("会话权限与选择不符，请在 Codex 中手动核对");
  if (
    resumed.model !== a.model ||
    (a.effort && resumed.reasoningEffort !== a.effort) ||
    resumed.approvalPolicy !== "on-request"
  )
    throw Error("Codex 无法保留所选模型或审批策略，请在原生会话中核对");
  return { threadId, restricted: effective !== expected };
}
export async function directory(threads: Thread[]) {
  const { projects, models } = await withServer(catalog);
  const paths = new Map<string, string>();
  for (const p of projects)
    for (const { path } of p.roots) paths.set(path, p.name || basename(path));
  for (const t of threads)
    if (t.cwd?.startsWith("/") && !paths.has(t.cwd))
      paths.set(t.cwd, basename(t.cwd));
  return {
    models,
    threads: threads.map((t) => ({
      id: t.id,
      title: (t.name || t.preview || t.id).slice(0, 80),
      workspace: t.cwd,
    })),
    workspaces: Array.from(paths, ([id, title]) => ({
      id,
      title: title + " · " + id,
    })),
  };
}
export async function openCodex(id: string, params?: URLSearchParams) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error("会话 ID 无效");
  await promisify(execFile)("/usr/bin/open", [
    "-a",
    "/Applications/ChatGPT.app",
    "codex://threads/" + id + (params ? "?" + params : ""),
  ]);
}
// Empty named threads do not appear in the normal history until their first turn.
export function readThread(threadId: string): Promise<Thread> {
  return withServer(
    async (send) =>
      (await send("thread/read", { threadId, includeTurns: false })).thread,
  );
}
