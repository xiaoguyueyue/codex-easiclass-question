import { setTimeout as pause } from "node:timers/promises";
import type { QuestionSource, QuestionTarget } from "../../shared/schemas/questions.ts";
import type { QuestionStore } from "../store/question-store.ts";
import { QuestionError } from "./config.ts";
import type { QuestionGateway } from "./gateway.ts";

type TaskRead = { revision: string; task: Awaited<ReturnType<QuestionGateway["task"]>>; expires: number };

export function createQuestionSync(store: QuestionStore, source: QuestionGateway, signal: AbortSignal) {
  const cache = new Map<string, TaskRead>();
  const key = (member: string, id: string) => `${member}:${id}`;

  async function check(member: string, item: QuestionSource, force: boolean, handled?: string | null) {
    if (item.assignee !== member || item.flowState !== 0) return null;
    const entry = cache.get(key(member, item.id));
    let task = entry?.task;
    if (force || entry?.revision !== item.revision || entry.expires <= Date.now()) {
      task = await source.task(item.id, member);
      cache.set(key(member, item.id), { revision: item.revision, task, expires: Date.now() + 5 * 60_000 });
    }
    if (!task || task.id === handled) return null;
    return task.node ? { ...item, currentNode: task.node } : item;
  }

  async function reconcile(member: string, force: boolean, change?: { previous: string }) {
    await source.metadata();
    const candidates = await source.active(member);
    const previous = new Map(store.tracked(member).map((row) => [row.id, row]));
    const active: QuestionSource[] = [];
    const departed = new Map<string, QuestionSource>();
    const candidatesById = new Set(candidates.map((item) => item.id));
    // A form's owner may remain unchanged after the task passes to another reviewer.
    // Bound workflow lookups and reuse unchanged assignments between full rechecks.
    for (let i = 0; i < candidates.length; i += 3) {
      signal.throwIfAborted();
      const batch = candidates.slice(i, i + 3);
      const calls = batch.map((item) => check(member, item, force, previous.get(item.id)?.handled));
      const checked = await Promise.all(calls);
      for (const [index, item] of batch.entries()) {
        const current = checked[index];
        if (current) active.push(current);
        else departed.set(item.id, item);
      }
      if ((i + 3) < candidates.length && force) await pause(250, undefined, { signal });
    }

    // A missing ticket can be closed or reassigned. Resolve each previous live ID.
    for (const row of previous.values()) {
      if (!row.active || candidatesById.has(row.id)) continue;
      signal.throwIfAborted();
      const latest = await source.get(row.id);
      if (latest) {
        const current = await check(member, latest, true, row.handled);
        if (current) active.push(current);
        else departed.set(row.id, latest);
      }
    }
    signal.throwIfAborted();
    store.apply(member, active, departed, change);
    const keep = new Set(candidates.map((item) => key(member, item.id)));
    for (const id of cache.keys()) if (!keep.has(id)) cache.delete(id);
  }

  async function refresh(target: QuestionTarget) {
    const old = store.read(target);
    if (old.item.assignee !== target.member) return old;
    const latest = await source.get(target.id);
    if (!latest) {
      if (old.active) store.update(target, old.item, false);
      throw new QuestionError("工单已不可用，请核对原单");
    }
    const current = await check(target.member, latest, true, old.handled);
    signal.throwIfAborted();
    store.update(target, current ?? latest, !!current);
    return store.read(target);
  }
  async function historyPage(member: string) {
    const position = store.historyPosition(member);
    const start = position.started ?? Date.now();
    const { items, next } = await source.history(member, position.cursor, position.since);
    signal.throwIfAborted();
    store.historyPage(member, items, start, next);
    return next !== null;
  }
  return { reconcile, refresh, historyPage, invalidate: (target: QuestionTarget) => cache.delete(key(target.member, target.id)) };
}
