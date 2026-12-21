// MCP Apps host bridge. No ticket data is sent to the model.
const requests = new Map();
let nextId = 0;
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => {
      requests.delete(id);
      reject(Error("宿主请求超时，请先刷新并核对操作结果。"));
    }, 85000);
    requests.set(id, (m) => {
      clearTimeout(timeout);
      if (m.error) reject(Error(m.error.message));
      else resolve(m.result);
    });
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  });
}
function applyHost(ctx) {
  if (ctx?.theme) document.documentElement.style.colorScheme = ctx.theme;
}
addEventListener("message", (e) => {
  const m = e.data;
  if (e.source !== parent || m?.jsonrpc !== "2.0") return;
  if (m.method === "ui/notifications/host-context-changed") applyHost(m.params);
  if (!m.method && requests.has(m.id)) {
    requests.get(m.id)(m);
    requests.delete(m.id);
  }
  if (m.method === "ui/resource-teardown")
    parent.postMessage({ jsonrpc: "2.0", id: m.id, result: {} }, "*");
});
const ready = request("ui/initialize", {
  protocolVersion: "2026-01-26",
  appInfo: { name: "codex-easiclass-question", version: "1.2.1" },
  appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
}).then((r) => {
  parent.postMessage(
    { jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} },
    "*",
  );
  applyHost(r.hostContext);
  const agentId = r.hostContext?.threadId || r.hostContext?.codexThreadId || "";
  return { agentId };
});
const writeActions = new Set([
  "submit",
  "rollback",
  "transfer",
  "createFeedback",
  "identify",
  "savePreferences",
  "spawn",
  "follow",
  "interrupt",
  "navigate",
  "link",
  "unlink",
  "save",
  "draft",
]);
async function call(action, params = {}) {
  if (action === "init") return ready;
  if (action === "visit") {
    if (!/^https:\/\//i.test(params.url))
      throw Error("附件没有可用的 HTTPS 地址");
    const r = await request("ui/open-link", { url: params.url });
    if (r?.isError) throw Error("未能打开链接");
    return;
  }
  if (action === "copy") {
    try {
      await navigator.clipboard.writeText(params.text);
    } catch {
      const t = document.createElement("textarea");
      t.value = params.text;
      document.body.append(t);
      t.select();
      const ok = document.execCommand("copy");
      t.remove();
      if (!ok) throw Error("请手动复制：" + params.text);
    }
    return;
  }
  const payload = JSON.stringify({ action, member: board.member, ...params });
  if (new Blob([payload]).size > 3900000)
    throw Error("单次上传请控制在 2.5 MB 以内");
  const result = await request("tools/call", {
    name: writeActions.has(action) ? "questions_change" : "questions_read",
    arguments: { view: "__VIEW_KEY__", payload },
  });
  if (result.isError)
    throw Error(result.content?.[0]?.text || "操作失败，请核对原单");
  return JSON.parse(result.content[0].text);
}
