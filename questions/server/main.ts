import { createInterface } from "node:readline";
import { viewKey } from "./view-key.ts";
import { readFileSync } from "node:fs";
import { backend, dataRoot } from "./backend.ts";
import { input } from "../shared/rpc.ts";
import { QuestionError, readQuestionConfig } from "./questions/config.ts";
const key = viewKey(dataRoot);
const html = readFileSync(
  new URL("./inbox.html", import.meta.url),
  "utf8",
).replaceAll("__VIEW_KEY__", key);
const icons = [
  {
    src:
      "data:image/svg+xml;base64," +
      readFileSync(new URL("./assets/question.svg", import.meta.url)).toString(
        "base64",
      ),
    mimeType: "image/svg+xml",
    sizes: ["any"],
  },
];
// Only the configured ticket site can serve inline media. Do not allow
// arbitrary attachment hosts or enable network calls from the app view.
function mediaOrigins() {
  try {
    const config = readQuestionConfig(dataRoot);
    return config ? [new URL(config.origin).origin] : [];
  } catch {
    return [];
  }
}
const resourceDomains = mediaOrigins();
// The desktop can discover tools on one version and read resources on a
// different, still-running worker. Keep the entry point stable across updates.
// Accept only the exact hashed aliases previously issued by 1.4.3–1.4.4.
const previousInbox = /^ui:\/\/questions\/inbox-[0-9a-f]{20}\.html$/;
const resource = {
  _meta: {
    ui: { csp: { resourceDomains } },
    "openai/widgetCSP": {
      resource_domains: resourceDomains,
      connect_domains: [],
    },
  },
  icons,
  uri: "ui://questions/inbox-v1.html",
  name: "问题",
  mimeType: "text/html;profile=mcp-app",
};
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
};
const tools = [
  {
    name: "open_questions",
    icons,
    title: "问题",
    description:
      "打开简道云问题中心：我的问题、处理记录、我发起的、会话关联与问题资料。仅显示界面，不提交任何表单。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations,
    _meta: {
      ui: { resourceUri: resource.uri },
      "openai/outputTemplate": resource.uri,
      "openai/ui": {
        entrypoints: [{ type: "global" }, { type: "thread" }],
        preferredModelDisplayMode: "fullscreen",
      },
    },
  },
  ...["questions_read", "questions_change"].map((name, i) => ({
    name,
    title: i ? "问题操作" : "问题查询",
    description: "仅供问题界面调用",
    inputSchema: {
      type: "object",
      properties: { view: { type: "string" }, payload: { type: "string" } },
      required: ["view", "payload"],
      additionalProperties: false,
    },
    annotations: i
      ? { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
      : annotations,
    _meta: { ui: { visibility: ["app"] } },
  })),
];
let api: ReturnType<typeof backend> | undefined;
const write = new Set([
  "submit",
  "rollback",
  "transfer",
  "createFeedback",
  "identify",
  "savePreferences",
  "prefill",
  "navigate",
  "link",
  "unlink",
  "save",
  "draft",
]);
const reply = (text: string, isError = false) => ({
  content: [{ type: "text", text }],
  isError,
});
async function handle(method: string, p: any = {}) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: [
          "2025-11-25",
          "2025-06-18",
          "2025-03-26",
          "2024-11-05",
        ].includes(p.protocolVersion)
          ? p.protocolVersion
          : "2025-11-25",
        capabilities: { tools: {}, resources: {} },
        serverInfo: {
          icons,
          name: "codex-easiclass-question",
          title: "问题",
          version: "1.4.5",
        },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools };
    case "resources/list":
      return { resources: [resource] };
    case "resources/templates/list":
      return { resourceTemplates: [] };
    case "resources/read":
      if (
        typeof p.uri === "string" &&
        (p.uri === resource.uri || previousInbox.test(p.uri))
      )
        return { contents: [{ ...resource, uri: p.uri, text: html }] };
      break;
    case "tools/call": {
      if (p.name === "open_questions")
        return reply("问题中心已打开，请在界面中选择工单。");
      if (
        !["questions_read", "questions_change"].includes(p.name) ||
        p.arguments?.view !== key
      )
        return reply("请重新打开问题页面", true);
      try {
        const a = input.parse(JSON.parse(p.arguments.payload));
        if (write.has(a.action) !== (p.name === "questions_change"))
          return reply("不支持该操作", true);
        if (!api) {
          api = backend();
          void api.start().catch(() => console.error("自动同步已暂停"));
        }
        const result = await api.run(a);
        return reply(JSON.stringify(result));
      } catch (e) {
        return reply(
          e instanceof QuestionError
            ? e.message
            : e instanceof Error &&
                e.name === "Error" &&
                !e.message.includes("/")
              ? e.message.slice(0, 180)
              : "请求未完成，请刷新核对工单状态和必填项",
          true,
        );
      }
    }
    default:
      throw { code: -32601, message: "Method not found" };
  }
  throw { code: -32602, message: "Invalid parameters" };
}
const out = (o: object) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  try {
    const req = JSON.parse(line);
    if (req.id == null) return;
    handle(req.method, req.params).then(
      (result) => out({ id: req.id, result }),
      (err) =>
        out({
          id: req.id,
          error: {
            code: err.code ?? -32603,
            message: err.message || "Request failed",
          },
        }),
    );
  } catch {
    out({ id: null, error: { code: -32700, message: "Parse error" } });
  }
});
rl.on("close", () => api?.close());
