import { setTimeout as pause } from "node:timers/promises";
import type {
  QuestionAction,
  QuestionTarget,
} from "../../shared/schemas/questions.ts";
import { memberCode } from "../../shared/schemas/questions.ts";
import { QUESTION_SYNC_INTERVAL } from "../../shared/domain/questions.ts";
import type { QuestionStore } from "../store/question-store.ts";
import { QuestionError, readQuestionConfig } from "./config.ts";
import { createGateway, type QuestionGateway } from "./gateway.ts";
import { createQuestionSync } from "./sync.ts";
import { performQuestion } from "./workflow.ts";

function safeError(error: unknown) {
  return error instanceof QuestionError
    ? error.message
    : "同步失败，已保留上次的工单和草稿";
}

export function createQuestionService(
  directory: string,
  store: QuestionStore,
  provided?: QuestionGateway,
) {
  const controller = new AbortController();
  const signal = controller.signal;
  let revision = Date.now();
  const publish = () => {
    revision = Math.max(revision + 1, Date.now());
  };
  let configurationError = "";
  function load() {
    try {
      const config = readQuestionConfig(directory);
      return config && createGateway(config, signal);
    } catch (error) {
      configurationError = safeError(error);
      return null;
    }
  }
  const gateway = provided ?? load();
  const sync = gateway && createQuestionSync(store, gateway, signal);


  // Serialise writes per ticket. Profile changes and full inbox sync wait for
  // all earlier tickets and prevent later work from crossing the change.
  let profileTail = Promise.resolve();
  const tickets = new Map<string, Promise<void>>();
  const submitting = new Set<string>();
  const keyOf = ({ member, id }: QuestionTarget) =>
    JSON.stringify([member, id]);
  function exclusive<T>(fn: () => Promise<T>, key?: string) {
    const before = key
      ? (tickets.get(key) ?? profileTail)
      : Promise.all([profileTail, ...tickets.values()]);
    const work = before.then(() => {
      signal.throwIfAborted();
      return fn();
    });
    const done = work.then(
      () => undefined,
      () => undefined,
    );
    if (key) {
      tickets.set(key, done);
      void done.then(() => {
        if (tickets.get(key) === done) tickets.delete(key);
      });
    } else {
      profileTail = done;
      tickets.clear();
    }
    return work;
  }

  const backfills = new Map<string, Promise<void>>();
  function updateHistory(member: string) {
    const existing = backfills.get(member);
    if (!sync || existing) return existing;
    const task = (async () => {
      try {
        while (!signal.aborted && store.profile()?.member === member) {
          if (!(await sync.historyPage(member))) break;
          publish();
          await pause(350, undefined, { signal });
        }
      } catch (error) {
        if (!signal.aborted && store.profile()?.member === member) {
          store.failed(
            member,
            `处理记录同步暂停，下次会继续。${safeError(error)}`,
          );
        }
      } finally {
        backfills.delete(member);
        publish();
      }
    })();
    backfills.set(member, task);
    return task;
  }

  const synchronizing = new Map<string, Promise<void>>();
  function synchronize(member: string, force: boolean) {
    const existing = synchronizing.get(member);
    if (existing) return existing;
    const task = exclusive(async () => {
      if (!sync) return;
      store.assertMember(member);
      try {
        await sync.reconcile(member, force);
      } catch (error) {
        if (!signal.aborted) store.failed(member, safeError(error));
        throw new QuestionError(safeError(error));
      } finally {
        // History can continue even if the workflow service is temporarily unavailable.
        if (!signal.aborted) void updateHistory(member);
        publish();
      }
    }).finally(() => {
      synchronizing.delete(member);
    });
    synchronizing.set(member, task);
    return task;
  }

  const board = () => {
    const data = store.board(!!gateway);
    return {
      ...data,
      kind: "list" as const,
      revision,
      error: configurationError || data.error,
    };
  };
  const refresh = async (target: QuestionTarget) => {
    const row = store.read(target);
    if (!sync) return row;
    try {
      const next = await sync.refresh(target);
      if (
        row.item.revision !== next.item.revision ||
        row.active !== next.active ||
        row.item.currentNode !== next.item.currentNode ||
        row.item.product !== next.item.product ||
        row.item.schoolCode !== next.item.schoolCode
      )
        publish();
      return next;
    } catch (error) {
      if (error instanceof QuestionError) publish();
      throw error;
    }
  };
  // Only open requests share a check. Submissions always validate independently.
  const opening = new Map<string, ReturnType<typeof refresh>>();
  function checkOpen(target: QuestionTarget) {
    const key = keyOf(target);
    const existing = opening.get(key);
    if (existing) return existing;
    const request = exclusive(() => refresh(target), key).finally(() =>
      opening.delete(key),
    );
    opening.set(key, request);
    return request;
  }
  async function questions(action: QuestionAction) {
    if (action.action === "list") return board();
    if (action.action === "acknowledge") {
      if (store.acknowledge(action.member, action.ids)) publish();
      return { kind: "ok", message: "已查看待办列表" };
    }
    if (action.action === "profiles")
      return { kind: "profiles", profiles: store.profiles() };
    if (action.action === "unlink") {
      return exclusive(async () => {
        if (!store.unlink(action, action.threadId))
          throw new QuestionError("会话关联已变更，请刷新后重试");

        publish();
        return board();
      }, keyOf(action));
    }
    if (!gateway || !sync)
      throw new QuestionError(configurationError || "请先配置简道云网关");
    if (action.action === "initiated") {
      store.assertMember(action.member);
      await gateway.metadata();
      const page = await gateway.initiated(action.member, action.cursor);
      store.assertMember(action.member);
      return { kind: "initiated", ...page };
    }
    if (action.action === "initiatedDetail") {
      store.assertMember(action.member);
      const item = await gateway.get(action.id);
      if (!item || item.creatorId !== action.member)
        throw new QuestionError("当前身份下没有这条发起记录");
      store.assertMember(action.member);
      let warning = "";
      const steps = await gateway.timeline(item.id, true).catch(() => {
        warning = "流程动态读取失败，请查看原单";
        return [];
      });
      store.assertMember(action.member);
      return { kind: "initiatedDetail", item, steps, warning };
    }
    if (action.action === "feedbackOptions") {
      store.assertMember(action.member);
      await gateway.metadata();
      store.assertMember(action.member);
      return { kind: "feedbackOptions", options: gateway.feedbackOptions };
    }
    if (action.action === "createFeedback") {
      const key = JSON.stringify(["feedback", action.member, action.draftId]);
      if (submitting.has(key))
        throw new QuestionError("这份草稿正在后台处理，请勿重复提交");
      submitting.add(key);
      return exclusive(async () => {
        store.assertMember(action.member);
        await gateway.metadata();
        const serial = await gateway.createFeedback(action);
        return { kind: "ok" as const, message: `反馈单已提交 · ${serial}` };
      }, key).finally(() => submitting.delete(key));
    }
    if (action.action === "linkable") {
      return {
        kind: "linkable",
        threadIds: store.linkable(action, action.threadIds),
      };
    }
    if (action.action === "sync") {
      await synchronize(action.member, true);
      store.assertMember(action.member);
      return board();
    }
    if (action.action === "identify") {
      return exclusive(async () => {
        if ((store.profile()?.member ?? "") !== action.previous)
          throw new QuestionError("身份已变更，请重新打开设置");
        await sync.reconcile(action.member, true, action);

        void updateHistory(action.member);
        publish();
        return board();
      });
    }
    if (action.action === "contacts") {
      const members = store.contacts(action);
      for (const contact of gateway.contacts)
        if (contact.member !== action.member)
          members.set(contact.member, contact.name);
      return {
        kind: "contacts",
        members: [...members]
          .filter(([id]) => memberCode.safeParse(id).success)
          .map(([member, name]) => ({ member, name })),
      };
    }
    const target: QuestionTarget = { member: action.member, id: action.id };
    if (action.action === "timeline") {
      store.read(target);
      const steps = await gateway.timeline(target.id, !action.force);
      store.assertMember(target.member);
      const opinions = store.opinions(target);
      return {
        kind: "timeline",
        steps: steps.map((step) => {
          const comment = opinions.get(step.id);
          return comment === undefined ? step : { ...step, comment };
        }),
      };
    }
    if (action.action === "open") {
      const row = action.refresh ? await checkOpen(target) : store.read(target);
      if (store.markViewed(target)) publish();
      return {
        kind: "detail",
        item: row.item,
        active: row.active,
        startedAt: row.startedAt,
        outcome: row.outcome,
        form: row.form,
        base: row.base,
        saved: row.saved,
        warning: row.warning,
        options: gateway.options,
        generating: false,
        generationError: "",
      };
    }
    const key = keyOf(target);
    const mutation =
      action.action === "submit" ||
      action.action === "transfer" ||
      action.action === "rollback";
    if (mutation) {
      if (submitting.has(key))
        throw new QuestionError("这条工单正在后台处理，请勿重复提交");
      submitting.add(key);
    }
    return exclusive(async () => {
      if (action.action !== "link") store.requireActive(target);
      let message: string;
      switch (action.action) {
        case "link": {
          store.link(target, action.threadId);
          message = "会话已关联";
          break;
        }
        case "save":
          store.save(target, action.revision, action.form);
          message = "草稿已保存";
          break;
        default:
          try {
            message = await performQuestion(store, gateway, action);
          } finally {
            sync.invalidate(target);
            publish();
          }
          return { kind: "ok" as const, message };
      }
      publish();
      return { kind: "ok" as const, message };
    }, key).finally(() => {
      if (mutation) submitting.delete(key);
    });
  }
  return {
    questions,
    index: () => ({
      hasArrivals: store.hasArrivals(),
      threadIds: store.currentThreads(),
      revision,
    }),
    async start(stop: AbortSignal) {
      if (!gateway) return;
      const aborted = AbortSignal.any([stop, signal]);
      while (!aborted.aborted) {
        // A scheduled sync must not queue unrelated work behind a slow submission.
        if (submitting.size) await Promise.all(tickets.values());
        if (aborted.aborted) break;
        const member = store.profile()?.member;
        if (member) await synchronize(member, false).catch(() => {});
        await pause(QUESTION_SYNC_INTERVAL, undefined, {
          signal: aborted,
        }).catch(() => {});
      }
    },
    dispose() {
      controller.abort();
    },
  };
}
