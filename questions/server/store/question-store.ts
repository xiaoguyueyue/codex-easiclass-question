import type { DatabaseSync } from "node:sqlite";
import type { QuestionBoard, QuestionDraft, QuestionProfile, QuestionSource, QuestionSummary, QuestionTarget } from "../../shared/schemas/questions.ts";

export const QUESTION_MIGRATION = `
  CREATE TABLE IF NOT EXISTS question_members (
    member TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    current INTEGER NOT NULL DEFAULT 0,
    synced_at INTEGER,
    history_at INTEGER,
    history_cursor TEXT,
    history_start INTEGER,
    error TEXT NOT NULL DEFAULT ''
  );
  CREATE UNIQUE INDEX IF NOT EXISTS question_current ON question_members(current) WHERE current = 1;
  CREATE TABLE IF NOT EXISTS question_items (
    member TEXT NOT NULL REFERENCES question_members(member) ON DELETE CASCADE,
    id TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    active INTEGER NOT NULL,
    viewed TEXT,
    started_at INTEGER,
    outcome TEXT NOT NULL DEFAULT '',
    handled_task TEXT,
    draft TEXT,
    base TEXT,
    warning TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(member, id)
  );
  CREATE TABLE IF NOT EXISTS question_threads (
    thread_id TEXT PRIMARY KEY,
    member TEXT NOT NULL,
    question_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (member, question_id) REFERENCES question_items(member, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS question_by_item ON question_threads(member, question_id, created_at);
`;

// This is separate from viewed. Entering the inbox clears the tab badge only.
export const QUESTION_ARRIVAL_MIGRATION = `
  ALTER TABLE question_items ADD COLUMN arrival INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS question_opinions (
    member TEXT NOT NULL, question_id TEXT NOT NULL, task TEXT NOT NULL, comment TEXT NOT NULL,
    PRIMARY KEY(member, question_id, task),
    FOREIGN KEY(member, question_id) REFERENCES question_items(member, id) ON DELETE CASCADE
  );
`;

type Profile = { member: string; name: string; syncedAt: number | null; historyAt: number | null; error: string };
type RecordRow = {
  snapshot: string; active: number; viewed: string | null; started_at: number | null;
  outcome: string; handled_task: string | null; draft: string | null; base: string | null; warning: string;
};

function historyOutcome(member: string, item: QuestionSource) {
  if (item.assignee !== member) return "已转出";
  return ["待他人处理", "流程已完成", "手动结束", "已否决"][item.flowState] ?? "流程已结束";
}

function decode(row: RecordRow) {
  const item: QuestionSource = JSON.parse(row.snapshot);
  const form: QuestionDraft = row.draft ? JSON.parse(row.draft) : item.form;
  return {
    item, form, active: Boolean(row.active), unread: row.viewed !== item.revision,
    startedAt: row.started_at, saved: row.draft !== null, base: row.base ?? item.revision,
    outcome: row.outcome, handled: row.handled_task, warning: row.warning,
  };
}

export function createQuestionStore(db: DatabaseSync) {
  function transaction<A extends unknown[],R>(fn:(...args:A)=>R) {
    return (...args:A) => {
      db.exec("BEGIN IMMEDIATE");
      try { const result=fn(...args); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
  }
  const current = db.prepare("SELECT member, name, synced_at AS syncedAt, history_at AS historyAt, error FROM question_members WHERE current = 1");
  const profile = () => current.get() as Profile | undefined;
  const assertMember = (member: string) => {
    if (profile()?.member !== member) throw new Error("已切换简道云身份，请重新打开问题");
  };
  const select = db.prepare("SELECT * FROM question_items WHERE member = ? AND id = ?");
  const fetchRow = (target: QuestionTarget) => select.get(target.member, target.id) as RecordRow | undefined;
  const read = (target: QuestionTarget) => {
    assertMember(target.member);
    const row = fetchRow(target);
    if (!row) throw new Error("未找到该问题，请刷新列表");
    return decode(row);
  };
  const requireActive = (target: QuestionTarget) => {
    const row = read(target);
    if (!row.active) throw new Error("该问题已离开你的待办，请查看处理记录");
    return row;
  };
  const getTarget = db.prepare("SELECT member, question_id AS id FROM question_threads WHERE thread_id = ?");
  const context = (threadId: string) => {
    const row = getTarget.get(threadId) as QuestionTarget | undefined;
    return row && row.member === profile()?.member ? {...row} : undefined;
  };
  const upsert = db.prepare(`INSERT INTO question_items (member, id, snapshot, active, arrival)
    VALUES (?, ?, ?, 1, (SELECT synced_at IS NOT NULL FROM question_members WHERE member = ?))
    ON CONFLICT(member, id) DO UPDATE SET snapshot = excluded.snapshot, active = 1, outcome = '', handled_task = NULL,
      arrival = CASE WHEN question_items.active = 0 THEN 1 ELSE question_items.arrival END,
      viewed = CASE WHEN question_items.active = 0 THEN NULL ELSE question_items.viewed END`);
  const archive = db.prepare(`UPDATE question_items SET active = 0, arrival = 0, outcome = ?, handled_task = ?,
    snapshot = COALESCE(?, snapshot) WHERE member = ? AND id = ?`);
  const saveDraft = db.prepare("UPDATE question_items SET draft = ?, base = ? WHERE member = ? AND id = ?");
  const setNotice = db.prepare("UPDATE question_items SET warning = ? WHERE member = ? AND id = ?");
  const start = db.prepare(`UPDATE question_items SET arrival = 0, started_at = COALESCE(started_at, ?), viewed = ?
    WHERE member = ? AND id = ?`);
  const threads = db.prepare("SELECT thread_id AS threadId, question_id AS id FROM question_threads WHERE member = ? ORDER BY created_at DESC");
  const linksFor = (member: string) => threads.all(member) as { threadId: string; id: string }[];
  const unbound = db.prepare(`SELECT candidate.value AS threadId FROM json_each(?) AS candidate
    WHERE NOT EXISTS (SELECT 1 FROM question_threads WHERE thread_id = candidate.value)`);
  const list = db.prepare("SELECT * FROM question_items WHERE member = ?");
  const byMember = (member: string) => (list.all(member) as RecordRow[]).map(decode);
  const pending = db.prepare("SELECT id, active, handled_task AS handled FROM question_items WHERE member = ? AND (active = 1 OR handled_task IS NOT NULL)");
  // Rechecking the current inbox must not deserialize years of closed records.
  const tracked = (member: string) => pending.all(member) as { id: string; active: number; handled: string | null }[];
  const historical = db.prepare(`INSERT INTO question_items (member, id, snapshot, active, viewed, outcome)
    VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT(member, id) DO UPDATE SET snapshot = excluded.snapshot,
    outcome = CASE WHEN question_items.handled_task IS NULL THEN excluded.outcome ELSE question_items.outcome END
    WHERE question_items.active = 0 AND
      json_extract(question_items.snapshot, '$.updatedAt') <= json_extract(excluded.snapshot, '$.updatedAt')`);
  function recordHistory(member: string, item: QuestionSource) {
    if (item.assignee !== member) return;
    const outcome = historyOutcome(member, item);
    historical.run(member, item.id, JSON.stringify(item), item.revision, outcome);
  }

  return {
    profile, assertMember, context, read, requireActive, tracked,
    contacts(target: { member: string; id?: string }) {
      if (target.id !== undefined) requireActive({ member: target.member, id: target.id });
      else assertMember(target.member);
      const members = new Map<string, string>();
      for (const { item } of byMember(target.member)) {
        for (const [id, name] of [[item.reporterId, item.reporter], [item.assistantId, item.assistantName],
          [item.form.confirmer, item.confirmerName], [item.assignee, item.name]] as const) {
          if (id && id !== target.member && (name || !members.has(id))) members.set(id, name || id);
        }
      }
      return members;
    },
    profiles() {
      return db.prepare("SELECT member, name FROM question_members ORDER BY synced_at DESC, member").all() as QuestionProfile[];
    },
    linkable(target: QuestionTarget, threadIds: string[]) {
      read(target);
      const rows = unbound.all(JSON.stringify(threadIds)) as { threadId: string }[];
      return rows.map((row) => row.threadId);
    },
    initialize(member: string) {
      if (!profile()) db.prepare("INSERT INTO question_members (member, current) VALUES (?, 1)").run(member);
    },
    hasArrivals() {
      return !!db.prepare("SELECT 1 FROM question_items WHERE member = ? AND active = 1 AND arrival = 1 LIMIT 1")
        .get(profile()?.member ?? "");
    },
    acknowledge(member: string, ids: string[]) {
      assertMember(member);
      return db.prepare(`UPDATE question_items SET arrival = 0 WHERE member = ? AND arrival = 1
        AND id IN (SELECT value FROM json_each(?))`).run(member, JSON.stringify(ids)).changes > 0;
    },
    currentThreads() {
      const member = profile()?.member;
      return member ? linksFor(member).map((link) => link.threadId) : [];
    },
    board(configured: boolean): QuestionBoard {
      const person = profile() ?? { member: "", name: "", syncedAt: null, historyAt: null, error: "" };
      const linked = linksFor(person.member);
      const index = new Map<string, string[]>();
      for (const link of linked) {
        const ids = index.get(link.id) ?? [];
        ids.push(link.threadId);
        index.set(link.id, ids);
      }
      const questions = byMember(person.member).map(({ item, active, unread, startedAt, outcome, saved }): QuestionSummary => ({
        id: item.id, serial: item.serial, title: item.title, url: item.url, priority: item.priority,
        reporter: item.reporter, module: item.module, category: item.category,
        reporterId: item.reporterId, assistantId: item.assistantId, assistantName: item.assistantName ?? "",
        // Older snapshots may lack product information.
        ...(item.platform === undefined ? {} : { platform: item.platform }),
        ...(item.channel === undefined ? {} : { channel: item.channel }),
        ...(item.submodule === undefined ? {} : { submodule: item.submodule }),
        ...(item.product === undefined ? {} : { product: item.product }),
        ...(active && item.currentNode ? { currentNode: item.currentNode } : {}),
        createdAt: item.createdAt, updatedAt: item.updatedAt,
        revision: item.revision, status: item.status, flowState: item.flowState, active, unread, startedAt, outcome,
        draft: saved, threadIds: index.get(item.id) ?? [],
      })).sort((a, b) => b.updatedAt - a.updatedAt || b.serial.localeCompare(a.serial));
      return { configured, ...person, questions, linked: linked.map((link) => link.threadId) };
    },
    historyPosition(member: string) {
      assertMember(member);
      return db.prepare(`SELECT history_cursor AS cursor, history_at AS since, history_start AS started
        FROM question_members WHERE member = ?`).get(member) as { cursor: string | null; since: number | null; started: number | null };
    },
    historyPage: transaction((member: string, items: QuestionSource[], started: number, next: string | null) => {
      assertMember(member);
      for (const item of items) if (item.flowState !== 0) recordHistory(member, item);
      db.prepare(`UPDATE question_members SET history_cursor = ?, history_start = ?, history_at = COALESCE(?, history_at),
        name = COALESCE(NULLIF(?, ''), name) WHERE member = ?`)
        .run(next, next ? started : null, next ? null : started, items[0]?.name ?? "", member);
    }),
    // Commit only a complete, validated active set. A failed page never retires other tickets.
    apply: transaction((member: string, items: QuestionSource[], departed: Map<string, QuestionSource>,
      change?: { previous: string }) => {
      if (change) {
        if ((profile()?.member ?? "") !== change.previous) throw new Error("身份已变更，请重新确认");
        db.prepare("UPDATE question_members SET current = 0 WHERE current = 1").run();
        db.prepare(`INSERT INTO question_members (member, current) VALUES (?, 1)
          ON CONFLICT(member) DO UPDATE SET current = 1`).run(member);
      }
      assertMember(member);
      const active = new Set(items.map((item) => item.id));
      for (const old of tracked(member)) {
        if (!old.active || active.has(old.id)) continue;
        const fresh = departed.get(old.id);
        archive.run(fresh ? historyOutcome(member, fresh) : "已离开待办", null,
          fresh ? JSON.stringify(fresh) : null, member, old.id);
      }
      for (const item of items) {
        if (item.assignee !== member || item.flowState !== 0) throw new Error("简道云返回了不匹配的负责人或流程状态");
        upsert.run(member, item.id, JSON.stringify(item), member);
      }
      for (const item of departed.values()) recordHistory(member, item);
      db.prepare(`UPDATE question_members SET name = COALESCE(NULLIF(?, ''), name), synced_at = ?, error = ''
        WHERE member = ?`).run(items[0]?.name ?? "", Date.now(), member);
    }),
    failed(member: string, error: string) {
      db.prepare("UPDATE question_members SET error = ? WHERE member = ? AND current = 1").run(error, member);
    },
    update(target: QuestionTarget, item: QuestionSource, active: boolean) {
      const old = read(target);
      if (item.id !== target.id) throw new Error("返回的工单标识不匹配");
      if (active && item.flowState === 0 && item.assignee === target.member) {
        upsert.run(target.member, target.id, JSON.stringify(item), target.member);
      } else {
        archive.run(old.handled ? old.outcome : historyOutcome(target.member, item),
          old.handled, JSON.stringify(item), target.member, target.id);
      }
    },
    markViewed(target: QuestionTarget) {
      const row = read(target);
      if (row.unread) db.prepare("UPDATE question_items SET arrival = 0, viewed = ? WHERE member = ? AND id = ?")
        .run(row.item.revision, target.member, target.id);
      return row.unread;
    },
    link: transaction((target: QuestionTarget, threadId: string) => {
      const row = read(target);
      const other = getTarget.get(threadId) as QuestionTarget | undefined;
      if (other && (other.member !== target.member || other.id !== target.id))
        throw new Error("这个会话已关联其他问题，不能重复关联");
      if (other) return false;
      db.prepare("INSERT INTO question_threads VALUES (?, ?, ?, ?)").run(threadId, target.member, target.id, Date.now());
      start.run(Date.now(), row.item.revision, target.member, target.id);
      return true;
    }),
    unlink(target: QuestionTarget, threadId: string) {
      assertMember(target.member);
      return db.prepare("DELETE FROM question_threads WHERE member = ? AND question_id = ? AND thread_id = ?")
        .run(target.member, target.id, threadId).changes > 0;
    },
    unlinkDeleted(threadId: string) {
      return db.prepare("DELETE FROM question_threads WHERE thread_id = ?").run(threadId).changes > 0;
    },
    save(target: QuestionTarget, base: string, form: QuestionDraft) {
      requireActive(target);
      saveDraft.run(JSON.stringify(form), base, target.member, target.id);
    },
    warn(target: QuestionTarget, warning: string) {
      setNotice.run(warning, target.member, target.id);
    },
    opinions(target: QuestionTarget) {
      assertMember(target.member);
      const rows = db.prepare("SELECT task, comment FROM question_opinions WHERE member = ? AND question_id = ?")
        .all(target.member, target.id) as { task: string; comment: string }[];
      return new Map(rows.map((row) => [row.task, row.comment]));
    },
    complete: transaction((target: QuestionTarget, task: string, outcome: string, comment: string = "") => {
      const row = requireActive(target);
      if (row.saved) {
        const updated = { ...row.item, form: row.form, status: row.form.status };
        if (outcome === "已提交") db.prepare("UPDATE question_items SET snapshot = ? WHERE member = ? AND id = ?")
          .run(JSON.stringify(updated), target.member, target.id);
      }
      if (comment) db.prepare("INSERT OR REPLACE INTO question_opinions VALUES (?, ?, ?, ?)")
        .run(target.member, target.id, task, comment);
      archive.run(outcome, task, null, target.member, target.id);
      setNotice.run("", target.member, target.id);
      saveDraft.run(null, null, target.member, target.id);
    }),
  };
}
export type QuestionStore = ReturnType<typeof createQuestionStore>;
