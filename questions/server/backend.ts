import { conversations } from "./conversation.ts";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import {
  createQuestionStore,
  QUESTION_MIGRATION,
  QUESTION_ARRIVAL_MIGRATION,
} from "./store/question-store.ts";
import { createQuestionService } from "./questions/service.ts";
import { questionsProcedure } from "../shared/schemas/questions.ts";
import { preferences, type Input } from "../shared/rpc.ts";
import { randomUUID } from "node:crypto";
import { DEFAULT_QUESTION_PROMPTS } from "../shared/domain/questions.ts";
import {
  listThreads,
  readThread,
  checkWorkspace,
  prepareThread,
  validateResume,
  directory,
  openCodex,
} from "./codex.ts";
export function backend(
  root = join(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "plugins/data/codex-easiclass-question",
  ),
  config = root,
) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, "questions.db");
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(
    "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;" +
      QUESTION_MIGRATION,
  );
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('question_items') WHERE name='arrival'",
      )
      .get()
  )
    db.exec(QUESTION_ARRIVAL_MIGRATION);
  db.exec(
    "CREATE TABLE IF NOT EXISTS feedback_drafts(member TEXT,key TEXT,value TEXT, PRIMARY KEY(member,key));COMMIT",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)",
  );
  // Multiple ChatGPT windows can each start a stdio server. Guard remote writes across them.
  db.exec(
    "CREATE TABLE IF NOT EXISTS operations(key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL)",
  );
  const store = createQuestionStore(db);
  const service = createQuestionService(config, store);
  const stop = new AbortController();
  const chat = conversations(stop.signal);
  function linked(member: string, id: string) {
    store.assertMember(member);
    if (!store.currentThreads().includes(id))
      throw Error("当前成员未关联此会话");
  }
  let cached: ReturnType<typeof directory> | undefined,
    expires = 0;
  const creating = new Set<string>();
  async function run(a: Input) {
    if (
      a.action !== "list" &&
      a.action !== "identify" &&
      !store.profile()?.member
    )
      throw Error("请先填写成员编号");
    switch (a.action) {
      case "preferences": {
        const row = db
          .prepare("SELECT value FROM preferences WHERE id=1")
          .get();
        return row
          ? preferences.parse(JSON.parse(String(row.value)))
          : { ...DEFAULT_QUESTION_PROMPTS, workspace: "" };
      }
      case "savePreferences": {
        if (a.settings.workspace) await checkWorkspace(a.settings.workspace);
        store.assertMember(a.member);
        db.prepare("INSERT OR REPLACE INTO preferences VALUES(1,?)").run(
          JSON.stringify(a.settings),
        );
        return { message: "已保存会话设置" };
      }
      case "directory":
        if (!cached || Date.now() >= expires) {
          expires = Date.now() + 60000;
          cached = directory().catch((e) => {
            cached = undefined;
            throw e;
          });
        }
        return cached;
      case "conversation":
      case "follow":
      case "interrupt": {
        const check = () => linked(a.member, a.threadId);
        check();
        if (a.action === "interrupt") return chat.interrupt(a.threadId);
        if (a.action === "follow")
          return chat.start(a.threadId, a.prompt, false, check);
        const result = await chat.view(a.threadId);
        check();
        return result;
      }
      case "unlink":
        if (chat.active(a.threadId)) throw Error("请先停止分析再取消关联");
        break;
      case "navigate":
        if (
          !store.currentThreads().includes(a.id) ||
          !(await readThread(a.id)).id
        )
          throw Error("当前账号中未找到此会话");
        await openCodex(a.id);
        return { ok: true };
      case "index":
        return service.index();
      case "drafts":
        store.assertMember(a.member);
        return db
          .prepare("SELECT key,value FROM feedback_drafts WHERE member=?")
          .all(a.member);
      case "draft":
        store.assertMember(a.member);
        if (a.value === null)
          db.prepare(
            "DELETE FROM feedback_drafts WHERE member=? AND key=?",
          ).run(a.member, a.key);
        else
          db.prepare(
            "INSERT OR REPLACE INTO feedback_drafts VALUES (?,?,?)",
          ).run(a.member, a.key, a.value);
        return { message: "草稿已更新" };
      case "spawn": {
        const { item } = store.read(a);
        if (creating.has(a.id)) throw Error("正在创建分析会话");
        creating.add(a.id);
        try {
          const workspace = a.workspace || join(root, "workspace");
          if (!a.workspace)
            mkdirSync(workspace, { recursive: true, mode: 0o700 });
          const threadId = await prepareThread(
            { ...a, workspace },
            item.serial,
          );
          await service.questions({
            action: "link",
            member: a.member,
            id: a.id,
            threadId,
          });
          const state = await chat.start(
            threadId,
            a.prompt,
            true,
            () => linked(a.member, threadId),
            (r) => validateResume(a, r),
          );
          cached = undefined;
          return { threadId, state };
        } finally {
          creating.delete(a.id);
        }
      }
      case "link":
        if (!(await listThreads([a.threadId])).length)
          throw Error("当前账号中未找到此会话");
    }
    if (
      a.action === "transfer" ||
      a.action === "rollback" ||
      a.action === "submit" ||
      a.action === "createFeedback"
    ) {
      const key = JSON.stringify([
        a.member,
        a.action === "createFeedback" ? "feedback:" + a.draftId : a.id,
      ]);
      const owner = randomUUID(),
        now = Date.now();
      const lease = db
        .prepare(
          "INSERT INTO operations VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE operations.expires < ?",
        )
        .run(key, owner, now + 600000, now);
      if (!lease.changes)
        throw Error("该工单正在处理或刚刚提交，请先核对原单。");
      try {
        return questionsProcedure.output.parse(await service.questions(a));
      } finally {
        db.prepare(
          "UPDATE operations SET expires=? WHERE key=? AND owner=?",
        ).run(Date.now() + 15000, key, owner);
      }
    }
    return questionsProcedure.output.parse(await service.questions(a));
  }
  return {
    run,
    start: () => service.start(stop.signal),
    close() {
      stop.abort();
      service.dispose();
      db.close();
    },
  };
}
