import { analysisText } from "./analysis.ts";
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
import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_QUESTION_PROMPTS } from "../shared/domain/questions.ts";
import {
  listThreads,
  readThread,
  checkWorkspace,
  prepareThread,
  queueAnalysis,
  directory,
  openCodex,
} from "./codex.ts";
export function backend(
  root = join(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "plugins/data/codex-easiclass-question",
  ),
  config = root,
  launch = openCodex,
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
  function linked(member: string, id: string) {
    store.assertMember(member);
    if (!store.currentThreads().includes(id))
      throw Error("当前成员未关联此会话");
  }
  let cached: ReturnType<typeof directory> | undefined,
    expires = 0;
  function settings() {
    const row = db.prepare("SELECT value FROM preferences WHERE id=1").get();
    return row
      ? preferences.parse(JSON.parse(String(row.value)))
      : { ...DEFAULT_QUESTION_PROMPTS, workspace: "" };
  }
  const fingerprint = (text: string) =>
    createHash("sha256").update(text).digest("hex");
  async function run(a: Input) {
    if (
      a.action !== "list" &&
      a.action !== "identify" &&
      !store.profile()?.member
    )
      throw Error("请先填写成员编号");
    switch (a.action) {
      case "preferences":
        return settings();
      case "analysisPreview": {
        const text = analysisText(store.read(a).item, settings());
        return { text, fingerprint: fingerprint(text) };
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
      case "navigate":
        linked(a.member, a.id);
        if ((await readThread(a.id)).id !== a.id)
          throw Error("当前账号中未找到此会话");
        linked(a.member, a.id);
        await launch(a.id);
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
        const text = analysisText(item, settings());
        if (a.preview && a.preview !== fingerprint(text))
          throw Error("工单或设置已更改，请重新预览后开始分析");
        if (text.length > 16000)
          throw Error("分析内容超过 16000 字，请预览并手动精简后发送");
        const key = JSON.stringify(["analysis", a.member, a.id]),
          owner = randomUUID(),
          now = Date.now();
        if (
          !db
            .prepare(
              "INSERT INTO operations VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE operations.expires < ?",
            )
            .run(key, owner, now + 180000, now).changes
        )
          throw Error("正在创建分析会话，请稍候");
        try {
          const workspace = a.workspace || join(root, "workspace");
          if (!a.workspace)
            mkdirSync(workspace, { recursive: true, mode: 0o700 });
          const threadId = await prepareThread(workspace, item.serial);
          await service.questions({
            action: "link",
            member: a.member,
            id: a.id,
            threadId,
          });
          cached = undefined;
          linked(a.member, threadId);
          try {
            await queueAnalysis(threadId, text);
          } catch {
            return {
              threadId,
              message:
                "已关联，但未确认消息入队。请打开原生会话核对，勿重复发送。",
            };
          }
          linked(a.member, threadId);
          try {
            await launch(threadId, true);
          } catch {
            return {
              threadId,
              message: "消息已排队，请点击已关联会话在 Codex 中打开。",
            };
          }
          return { threadId, message: "分析已排队，请在 Codex 会话中查看" };
        } finally {
          db.prepare("DELETE FROM operations WHERE key=? AND owner=?").run(
            key,
            owner,
          );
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
