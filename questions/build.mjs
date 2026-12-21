import {
  readFileSync as read,
  writeFileSync as write,
  copyFileSync as copy,
} from "node:fs";
import { build } from "esbuild";
import ts from "typescript";
const src = (f) => read(f, "utf8");
const dir = "../plugins/questions/";
const domain = ts
  .transpileModule(
    src("shared/domain/questions.ts").replace(/^export /gm, ""),
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  )
  .outputText.replace("export {};", "");
const code =
  domain +
  src("ui/host.js") +
  "\n" +
  ["app", "controls", "composer"].map((f) => src("ui/" + f + ".js")).join("\n");
new Function(code);
const html =
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Codex Easiclass Question</title><style>' +
  src("ui/style.css") +
  '</style><body><aside></aside><main></main><dialog></dialog><div role="status" id="toast"></div><script>' +
  code +
  "</script></body></html>";
write(dir + "inbox.html", html);
copy("../LICENSE", dir + "LICENSE");
copy("node_modules/zod/LICENSE", dir + "ZOD-LICENSE");
await build({
  entryPoints: ["server/main.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  outfile: dir + "server.mjs",
});
