import { withServer, type Send } from "./connection.ts";
type Message = { role: "user" | "assistant"; text: string };
type State = {
  messages: Message[];
  running: boolean;
  status: string;
  issue: string;
  permission: string;
  restricted?: boolean;
};
type Job = {
  fullConfirmed: boolean;
  state: State;
  cancel: () => Promise<void>;
  expires: number;
};
function historyMessages(turns: any[]): Message[] {
  const messages: Message[] = [];
  for (const turn of [...turns].reverse())
    for (const item of turn.items || []) {
      if (item.type === "userMessage") {
        const text = item.content
          .filter((v: any) => v.type === "text")
          .map((v: any) => v.text)
          .join("\n");
        messages.push({ role: "user", text: text || "（附件）" });
      } else if (item.type === "agentMessage" && item.text)
        messages.push({ role: "assistant", text: item.text });
    }
  return messages
    .slice(-50)
    .map((m) => ({ ...m, text: m.text.slice(0, 32000) }));
}
async function read(send: Send, threadId: string) {
  const page = await send("thread/turns/list", {
    threadId,
    itemsView: "full",
    limit: 15,
    sortDirection: "desc",
    deferImages: true,
  });
  return historyMessages(page.data);
}
export function conversations(signal: AbortSignal) {
  const jobs = new Map<string, Job>();
  function sweep() {
    for (const [key, job] of jobs)
      if (!job.state.running && job.expires < Date.now()) jobs.delete(key);
  }
  async function view(threadId: string): Promise<State> {
    sweep();
    const job = jobs.get(threadId);
    if (job) return job.state;
    return withServer(async (send) => {
      const matches = await send("thread/list", {
        currentAccountOnly: true,
        includedThreadIds: [threadId],
        sourceKinds: ["vscode", "appServer", "cli"],
        modelProviders: [],
        archived: false,
      });
      if (!matches.data.some((x: any) => x.id === threadId))
        throw Error("当前账号未找到此会话，请在 Codex 中核对");
      return {
        messages: await read(send, threadId),
        running: false,
        status: "",
        issue: "",
        permission: "",
      };
    });
  }
  async function start(
    threadId: string,
    prompt: string,
    first: boolean,
    check: () => void,
    validate?: (r: any) => boolean,
  ) {
    sweep();
    const prior = jobs.get(threadId);
    if (prior?.state.running) throw Error("此会话正在分析");
    const previous = first ? [] : (await view(threadId)).messages.slice(-49);
    check();
    if (jobs.get(threadId) !== prior) throw Error("会话状态已改变，请重新打开");
    const state: State = {
      messages: [...previous, { role: "user", text: prompt }],
      running: true,
      status: "正在连接 Codex…",
      issue: "",
      permission: "",
    };
    let finishTurn!: () => void;
    const completed = new Promise<void>((resolve) => {
      finishTurn = resolve;
    });
    let turnId = "",
      cancelled = false,
      finished = false;
    let connection: Send | undefined;
    const replies = new Map<string, Message>();
    function finish(error = "") {
      if (finished) return;
      finished = true;
      state.issue = error;
      state.status = "";
      finishTurn();
    }
    async function cancel() {
      cancelled = true;
      if (turnId && connection && !finished)
        await connection("turn/interrupt", { threadId, turnId });
    }
    const job = {
      fullConfirmed: prior?.fullConfirmed ?? false,
      state,
      cancel,
      expires: Infinity,
    };
    jobs.set(threadId, job);
    function notice(method: string, p: any) {
      if (finished || (p.threadId && p.threadId !== threadId)) return;
      switch (method) {
        case "connection/closed":
          finish("连接已断开，请重新打开会话核对进度");
          break;
        case "interactive/request":
          state.status = "需要交互，未自动授权。请在原生会话中处理。";
          break;
        case "item/started":
          if (p.item?.type === "commandExecution")
            state.status = "正在执行命令…";
          break;
        case "item/agentMessage/delta":
        case "item/completed": {
          const final = method === "item/completed";
          if (final && p.item?.type !== "agentMessage") break;
          const id = final ? p.item.id : p.itemId;
          let msg = replies.get(id);
          if (!msg) {
            msg = { role: "assistant", text: "" };
            state.messages.push(msg);
            replies.set(id, msg);
          }
          msg.text = final ? p.item.text : msg.text + p.delta;
          state.status = "正在分析…";
          break;
        }
        case "turn/completed":
          if (turnId && turnId !== p.turn.id) break;
          finish(
            p.turn.status === "failed"
              ? "分析失败：" + (p.turn.error?.message || "请检查模型和网络")
              : p.turn.status === "interrupted"
                ? "已停止"
                : "",
          );
          break;
      }
    }
    void withServer(
      async (send) => {
        connection = send;
        const r = await send("thread/resume", {
          threadId,
          historyMode: "paginated",
        });
        state.permission = r.sandbox?.type;
        state.restricted = validate?.(r);
        if (
          !first &&
          state.permission === "dangerFullAccess" &&
          !job.fullConfirmed
        )
          throw Error("完全访问会话请在原生 Codex 中继续");
        if (first && validate && state.permission === "dangerFullAccess")
          job.fullConfirmed = true;
        if (cancelled) return finish("已停止");
        check();
        state.status = "正在分析…";
        const result = await send("turn/start", {
          threadId,
          input: [{ type: "text", text: prompt, text_elements: [] }],
          approvalPolicy: "on-request",
        });
        turnId = result.turn.id;
        if (cancelled) await cancel();
        await completed;
      },
      notice,
      signal,
    )
      .catch((e) => {
        state.issue = e.message.includes("active writer")
          ? "会话正被其他窗口使用，请在 Codex 中继续。"
          : e.message;
        state.status = "";
      })
      .finally(() => {
        state.running = false;
        job.expires = Date.now() + 60000;
      });
    return state;
  }
  return {
    view,
    start,
    async interrupt(threadId: string) {
      const job = jobs.get(threadId);
      if (!job?.state.running) throw Error("没有可停止的分析");
      await job.cancel();
      return { ok: true };
    },
    active: (id: string) => jobs.get(id)?.state.running,
  };
}
