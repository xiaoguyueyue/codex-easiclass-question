const { chromium } = require("playwright-core"),
  assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1180, height: 720 },
    });
    const errors = [];
    page.on("console", (e) => console.log(e.text().slice(0, 140)));
    page.on("pageerror", (e) => {
      console.error(e);
      errors.push(e);
    });
    page.setDefaultTimeout(2200);
    const html = require("fs").readFileSync(
      "../plugins/questions/inbox.html",
      "utf8",
    );
    await page.route("https://test.invalid/", (r) =>
      r.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto("https://test.invalid/");
    await page.setContent(
      '<iframe style="width:100%;height:690px" sandbox="allow-scripts"></iframe>',
    );
    await page.evaluate((html) => {
      const frame = document.querySelector("iframe");
      const item = {
        id: "t",
        serial: "Q-18921",
        title: "通知已读后未刷新",
        description: "示例说明",
        module: "通知",
        reporter: "小明",
        priority: "P1",
        active: true,
        unread: true,
        threadIds: [],
        updatedAt: Date.now(),
        attachments: [],
        evidence: [],
        flowState: 0,
      };
      const board = {
        member: "",
        name: "用户",
        configured: true,
        questions: [item],
        linked: [],
        syncedAt: Date.now(),
      };
      let drafts = [],
        prefs = {
          workspace: "",
          firstMessage: "问题 {{serial}}",
          context: "上下文 {{serial}}",
        };
      window.actions = [];
      window.onmessage = async (e) => {
        const { id, method, params } = e.data;
        if (method === "ui/initialize")
          return frame.contentWindow.postMessage(
            { jsonrpc: "2.0", id, result: { hostContext: { theme: "light" } } },
            "*",
          );
        if (method !== "tools/call") return;
        const p = JSON.parse(params.arguments.payload);
        window.actions.push(p.action);
        let data = { message: "OK" };
        switch (p.action) {
          case "init":
            data = {
              theme: {
                foreground: "#171717",
                surface0: "#fff",
                surface1: "#f7f7f7",
                surface2: "#ddd",
                border: "#eee",
                foregroundMuted: "#777",
                accent: "#367ACA",
                statusDanger: "#AA2222",
              },
            };
            break;
          case "identify":
            board.member = p.member;
            data = board;
            break;
          case "preferences":
            data = prefs;
            break;
          case "savePreferences":
            prefs = p.settings;
            break;
          case "spawn":
            window.sent = p;
            item.threadIds = ["demo"];
            data = { threadId: "demo", message: "分析已排队" };
            break;
          case "analysisPreview":
            data = { text: "示例说明 [已隐藏]" };
            break;
          case "navigate":
            window.opened = p.id;
            break;
          case "list":
          case "sync":
            data = board;
            break;
          case "directory":
            data = {
              threads: [{ title: "已有会话", id: "chat-1" }],
              workspaces: [{ id: "/tmp", title: "测试工作区" }],
            };
            break;
          case "open":
            if (p.refresh) await new Promise((r) => setTimeout(r, 1300));
            data = {
              item,
              kind: "detail",
              form: {},
              active: true,
              options: { types: [], causes: [] },
            };
            break;
          case "timeline":
            data = { steps: [] };
            break;
          case "contacts":
            data = {
              members: [
                "陈晓",
                "林杉",
                "小予",
                "李安",
                "郭然",
                "罗明",
                "程夏",
                "刘辰",
                "陈阳",
                "陈晨",
                "方夏",
                "李星",
              ].map((name, i) => ({ name, member: "DEMO-" + (100 + i) })),
            };
            break;
          case "linkable":
            data = { threadIds: ["chat-1"] };
            break;
          case "link":
            item.threadIds = [p.threadId];
            break;
          case "unlink":
            item.threadIds = [];
            data = board;
            break;
          case "initiated":
            data = { items: [item] };
            break;
          case "feedbackOptions":
            data = { options: { unavailable: [], required: [], causes: [] } };
            break;
          case "draft":
            drafts = [{ key: p.key, value: p.value }];
            break;
          case "drafts":
            data = drafts;
            break;
        }
        frame.contentWindow.postMessage(
          {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          },
          "*",
        );
      };
      frame.srcdoc = html;
    }, html);
    const f = page.frameLocator("iframe"),
      el = (s) => f.locator(s),
      click = (a) =>
        el('[data-action="' + a + '"]')
          .first()
          .click(),
      ok = () => el("dialog [data-submit]").click();
    async function shot(name, selector) {
      if (!process.env.PREVIEWS) return;
      const target = selector ? el(selector) : page;
      await target.screenshot({
        path: process.env.PREVIEWS + "/" + name + ".png",
      });
    }
    await el(".onboard input").waitFor();
    assert.equal(await el(".onboard input").inputValue(), "");
    await el(".onboard input").fill("   ");
    assert(await el(".onboard button").isDisabled());
    assert.deepEqual(await page.evaluate(() => window.actions), ["list"]);
    await el(".onboard input").fill("self");
    await el(".onboard input").press("Enter");
    await el(".row").first().waitFor();
    await el("[data-field=priority]").click();
    await el(".flyout button").last().click();
    assert.equal(await el("#priority").inputValue(), "P1");
    await el("[data-field=priority]").click();
    await el(".flyout button").first().click();
    await click("preferences");
    assert.equal(await el("dialog [name=member]").inputValue(), "self");
    await el("dialog .project-trigger").click();
    const area = await el("dialog .project").boundingBox();
    const dropdown = await el("dialog .projects").boundingBox();
    assert.equal(dropdown.x, area.x);
    assert.equal(dropdown.width, area.width);
    await el("dialog [data-path]").last().click();
    await el("dialog [name=workspace]").fill("/tmp");
    await el("dialog [name=firstMessage]").fill("分析 {{serial}} {{serial}}");
    await ok();
    if (process.env.SCREENSHOT)
      await page.screenshot({ path: process.env.SCREENSHOT });
    await el(".row time").hover();
    const hover = await el(".row").evaluate((e) => [
      getComputedStyle(e).backgroundColor,
      getComputedStyle(e.querySelector("button:not(.id)")).backgroundColor,
    ]);
    assert.notEqual(hover[0], "rgba(0, 0, 0, 0)");
    assert.equal(hover[1], "rgba(0, 0, 0, 0)");
    await el(".row .id").click();
    assert.equal(
      await page.evaluate(() => window.actions.includes("open")),
      false,
    );
    const started = Date.now();
    await el(".row time").click();
    await el("[data-action=analyze]").waitFor({ timeout: 800 });
    console.log(
      "cached detail visible in",
      Date.now() - started,
      "ms with 1300ms refresh delay",
    );
    assert.equal(
      await page.evaluate(() => window.actions.includes("timeline")),
      false,
    );
    await click("back");
    await click("open:t");
    await el("[data-action=analyze]").waitFor();
    assert.equal(await el("main [name=workspace]").inputValue(), "/tmp");
    await el("main .project-trigger").click();
    await el("main .project-query").fill("测试");
    await el("main [data-path]").first().click();
    assert.equal(await el("#prompt,#messages,#reply,.composer").count(), 0);
    await click("previewAnalysis");
    await el("#analysisPreview p").waitFor();
    assert.match(await el("#analysisPreview p").textContent(), /已隐藏/);
    assert.equal(await page.evaluate(() => window.sent), undefined);
    await click("previewAnalysis");
    await shot("native-launch");
    await click("analyze");
    await el("main [data-action='chat:demo']").first().waitFor();
    assert.equal(await el("dialog").isVisible(), false);
    assert.equal(await el(".native-launch,#messages,#reply").count(), 0);
    const sent = await page.evaluate(() => window.sent);
    assert.deepEqual(sent, {
      id: "t",
      member: "self",
      action: "spawn",
      workspace: "/tmp",
    });
    await el("main [data-action='chat:demo']").first().click();
    await page.waitForFunction(() => window.opened === "demo");
    assert.equal(
      await page.evaluate(
        () => window.actions.filter((a) => a === "spawn").length,
      ),
      1,
    );
    assert.equal(
      await page.evaluate(() => window.actions.includes("conversation")),
      false,
    );
    await el("#flow summary").click();
    await el("#steps").getByText("暂无流程动态").waitFor();
    await click("unlink:demo");
    await ok();
    await click("link");
    await el("[data-field=threadId]").click();
    await el(".flyout .choices button").first().click();
    await ok();
    await click("unlink:chat-1");
    await ok();
    await click("submit");
    await el("[name=analysis]").fill("示例");
    await click("save");
    await click("transfer");
    await el("[name=recipient]").fill("demo");
    await el("[name=comment]").fill("跟进");
    await ok();
    assert.equal(
      await page.evaluate(() => window.actions.includes("transfer")),
      false,
    );
    await ok();
    await el(".row").first().waitFor();
    assert.equal(
      await page.evaluate(() => window.actions.includes("transfer")),
      true,
    );
    await click("report");
    await el("[name=description]").fill("新的反馈");
    const person = el("input[name=confirmerId]");
    await el(".form-fields").evaluate((e) => {
      e.scrollTop = e.scrollHeight;
    });
    await person.click();
    await el(".flyout").waitFor();
    assert.equal(
      (await el(".flyout").boundingBox()).x,
      (await person.boundingBox()).x,
    );
    assert.equal(
      (await el(".flyout").boundingBox()).width,
      (await person.boundingBox()).width,
    );
    await shot("member");
    await person.fill("林");
    await el(".flyout .choices button").first().click();
    assert.equal(await person.inputValue(), "DEMO-101");
    await el("input[name=assigneeId]").fill("DEMO-104");
    await el(".flyout .choices button").first().click();
    assert.equal(await el("input[name=assigneeId]").inputValue(), "DEMO-104");
    const picker = page.waitForEvent("filechooser");
    await el(".drop-zone").last().click();
    await (
      await picker
    ).setFiles({
      name: "示例.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("demo"),
    });
    await el(".file-row").first().waitFor();
    await page.mouse.move(5, 5);
    await el(".form-fields").evaluate((e) => {
      e.scrollTop = e.scrollHeight;
    });
    await shot("feedback");
    assert.equal(await el(".upload input:visible").count(), 0);
    assert.equal(
      (await el(".drop-zone").first().boundingBox()).y,
      (await el(".drop-zone").last().boundingBox()).y,
    );
    await el(".drop-zone")
      .first()
      .evaluate((zone) => {
        const dt = new DataTransfer();
        dt.items.add(new File(["fixture"], "demo.png", { type: "image/png" }));
        zone.dispatchEvent(
          new DragEvent("drop", { bubbles: true, dataTransfer: dt }),
        );
      });
    assert.equal(await el(".file-row").count(), 2);
    await el(".file-row button").first().click();
    await el(".file-row button").click();
    assert.equal(await el(".file-row").count(), 0);
    await el('[data-action^="draft:"]').click();
    await click("drafts");
    await el('dialog [data-action^="report:"]').click();
    assert.equal(await el("[name=description]").inputValue(), "新的反馈");
    assert.equal(await el("input[name=confirmerId]").inputValue(), "DEMO-101");
    assert.equal(await el(".file-row").count(), 0);
    await click("close");
    await click("page:mine");
    await page.setViewportSize({ width: 385, height: 740 });
    await el("main").evaluate((e) => {
      e.ownerDocument.documentElement.style.colorScheme = "dark";
    });
    await click("report");
    await el(".form-fields").evaluate((e) => {
      e.scrollTop = e.scrollHeight;
    });
    await el("[name=confirmerId]").click();
    await el(".flyout").waitFor();
    const small = await el(".flyout").boundingBox();
    assert(small.x + small.width < 385);
    await shot("narrow");
    await page.keyboard.press("Escape");
    assert(await el("dialog").isVisible());
    await click("close");
    await click("open:t");
    await el("[data-action=analyze]").waitFor();
    await shot("dark");
    assert(
      await el(".native-launch").evaluate(
        (el) => el.scrollWidth <= el.clientWidth,
      ),
    );
    await el("main [data-action=menu]").click();
    await el("aside.open").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "PASS frame: filters, searchable contacts by name/ID, select/drop/remove attachments, dark mode, project alignment, cached open, lazy flow, native launch, preview, reopen, link, unlink, save, double-confirm transfer, draft restore, narrow menu (mock RPC)",
    );
  } finally {
    await browser.close();
  }
})();
