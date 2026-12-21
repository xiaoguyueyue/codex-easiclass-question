import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const binary =
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
export type Send = (method: string, params: object) => Promise<any>;
// No persistent chat transport. Release the app-server before opening the native thread.
export async function withServer<T>(fn: (send: Send) => Promise<T>) {
  const child = spawn(binary, ["app-server"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  let id = 0;
  const pending = new Map<number, (msg: any) => void>();
  function write(msg: object) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }
  const stop = () => {
    child.kill();
  };
  child.stdin.on("error", () => {});
  child.on("error", () => lines.close());
  lines.on("line", (line) => {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      return;
    }
    if (!r.method) {
      pending.get(r.id)?.(r);
      return;
    }
    if (r.id != null) {
      // A custom surface cannot safely grant approvals on the user's behalf.
      write({
        id: r.id,
        error: {
          code: -32601,
          message: "Interactive request unavailable in this view",
        },
      });
      return;
    }
  });
  lines.on("close", () => {
    for (const cb of pending.values())
      cb({ error: { message: "会话服务已断开" } });
  });
  const send: Send = (method, params) =>
    new Promise((resolve, reject) => {
      if (child.stdin.destroyed) return reject(Error("会话服务已关闭"));
      const requestId = ++id;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(Error("Codex 请求超时"));
      }, 20000);
      pending.set(requestId, (r) => {
        clearTimeout(timer);
        pending.delete(requestId);
        if (r.error) reject(Error("Codex: " + r.error.message));
        else resolve(r.result);
      });
      write({ method, params, id: requestId });
    });
  try {
    await send("initialize", {
      clientInfo: { name: "questions_inbox", version: "1.3.0" },
      capabilities: { experimentalApi: true },
    });
    write({ method: "initialized" });
    return await fn(send);
  } finally {
    child.stdin.end();
    const grace = setTimeout(stop, 3000);
    grace.unref();
    await closed;
    clearTimeout(grace);
  }
}
