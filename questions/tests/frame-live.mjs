// Desktop adapter smoke test: real installed MCP over stdio; replace only the host iframe transport.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const root = join(
  homedir(),
  ".codex/plugins/cache/codex-easiclass-question/codex-easiclass-question/1.4.4",
);
const spec = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8"))
  .mcpServers.questions;
const temp = mkdtempSync(join(tmpdir(), "frame-test-"));
function start() {
  const child = spawn(spec.command, spec.args, {
    cwd: root,
    env: { ...process.env, CODEX_HOME: temp },
    stdio: ["pipe", "pipe", "inherit"],
  });

  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  return child;
}
let seq = 0;
const pending = new Map();
const errors = [];
let child = start();
async function stop() {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.stdin.end();
  assert.equal(await exited, 0);
}
async function rpc(method, params) {
  const id = ++seq;
  const msg = await new Promise((r) => {
    pending.set(id, r);
    child.stdin.write(
      JSON.stringify({ id, jsonrpc: "2.0", method, params }) + "\n",
    );
  });
  assert(!msg.error);
  return msg.result;
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  await rpc("initialize", { protocolVersion: "2025-11-25" });
  const uri = (await rpc("resources/list", {})).resources[0].uri;
  const html = (await rpc("resources/read", { uri })).contents[0].text;
  // Restore the cached page without reloading its HTML from the new process.
  await stop();
  child = start();
  await rpc("initialize", { protocolVersion: "2025-11-25" });
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
  });
  page.on("pageerror", () => errors.push("script"));
  await page.route("**/*", (route) =>
    route.request().url() === "https://test.invalid/"
      ? route.fulfill({
          contentType: "text/html",
          body: '<iframe sandbox="allow-scripts" width="1160" height="720"></iframe>',
        })
      : route.abort(),
  );
  await page.goto("https://test.invalid/");
  await page.exposeFunction("bridge", async (params) => {
    const { action } = JSON.parse(params.arguments.payload);
    if (action === "acknowledge")
      return { content: [{ type: "text", text: "{}" }] };
    assert(
      ["list", "directory", "index", "initiated", "drafts"].includes(action),
    );
    const r = await rpc("tools/call", params);
    if (r.isError) errors.push(action);
    return r;
  });
  await page.evaluate((html) => {
    const frame = document.querySelector("iframe");
    onmessage = async ({ data: { method, params, id } }) => {
      if (id === undefined) return;
      const result =
        method === "ui/initialize"
          ? { hostContext: { theme: "dark" } }
          : await window.bridge(params);
      frame.contentWindow.postMessage({ jsonrpc: "2.0", id, result }, "*");
    };
    frame.srcdoc = html;
  }, html);
  const f = page.frameLocator("iframe");
  await f.locator(".onboard input").waitFor({ timeout: 10000 });
  assert.equal(await f.locator(".onboard input").inputValue(), "");
  assert(await f.locator(".onboard button").isDisabled());
  assert.equal(await f.locator(".row").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS cached installed HTML + restarted MCP via test host; no desktop UI assertions",
  );
} finally {
  await browser.close();
  await stop();
  rmSync(temp, { recursive: true, force: true });
}
