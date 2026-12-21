// One anchored menu for the composer, editable suggestions and fixed choices.
// Mount under the active dialog so the top layer never escapes its focus scope.
let activeMenu = null;
function closeMenu(restore = false) {
  const entry = activeMenu;
  if (!entry) return;
  activeMenu = null;
  entry.anchor.setAttribute("aria-expanded", "false");
  entry.panel.remove();
  if (restore && entry.anchor.isConnected)
    entry.anchor.focus({ preventScroll: true });
}
function menuAt(anchor, width, alignRight = false) {
  closeProjects();
  closeMenu();
  const panel = document.createElement("div");
  panel.className = "flyout";
  panel.setAttribute("popover", "manual");
  panel.setAttribute("role", "group");
  (anchor.closest("dialog") || document.body).append(panel);
  panel.showPopover();
  anchor.setAttribute("aria-expanded", "true");
  function place() {
    if (!anchor.isConnected) {
      closeMenu();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const w = Math.min(width || rect.width, innerWidth - 16);
    const left = Math.min(
      innerWidth - w - 8,
      Math.max(8, alignRight ? rect.right - w : rect.left),
    );
    const up = rect.top - 14,
      down = innerHeight - rect.bottom - 14;
    const above =
      up > down &&
      (anchor.closest(".controls") ||
        down < Math.min(310, panel.scrollHeight + 10));
    Object.assign(panel.style, {
      left: left + "px",
      width: w + "px",
      maxHeight:
        Math.max(
          64,
          Math.min(anchor.matches("input") ? 222 : 360, above ? up : down),
        ) + "px",
      top: above ? "auto" : rect.bottom + 5 + "px",
      bottom: above ? innerHeight - rect.top + 5 + "px" : "auto",
    });
  }
  const menu = { anchor, panel, place };
  activeMenu = menu;
  return menu;
}
for (const event of ["pointerdown", "focusin"])
  document.addEventListener(
    event,
    (e) => {
      if (
        activeMenu &&
        !activeMenu.panel.contains(e.target) &&
        !activeMenu.anchor.contains(e.target)
      )
        closeMenu();
    },
    true,
  );
document.addEventListener(
  "scroll",
  (e) => {
    if (!activeMenu || activeMenu.panel.contains(e.target)) return;
    const { anchor, place } = activeMenu;
    const bounds = anchor.getBoundingClientRect();
    const area = anchor.closest(".form-fields")?.getBoundingClientRect() || {
      top: 0,
      bottom: innerHeight,
    };
    if (bounds.top < area.top || bounds.bottom > area.bottom) closeMenu();
    else place();
  },
  true,
);
window.addEventListener("resize", () => closeMenu());
modal.addEventListener("close", () => closeMenu());
document.addEventListener(
  "keydown",
  (e) => {
    if (!activeMenu || e.isComposing) return;
    const { panel, anchor } = activeMenu;
    if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
      }
      closeMenu(e.key === "Escape");
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
    const items = [...panel.querySelectorAll("button:not(:disabled)")];
    if (!items.length) return;
    const index = items.findIndex(
      (b) => b.classList.contains("highlight") || b === document.activeElement,
    );
    if (e.key === "Enter") {
      if (index < 0 && anchor.tagName === "INPUT" && items.length !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      items[Math.max(0, index)].click();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const next =
      e.key === "ArrowDown"
        ? (index + 1) % items.length
        : index < 1
          ? items.length - 1
          : index - 1;
    for (const item of items) item.classList.remove("highlight");
    items[next].classList.add("highlight");
    items[next].scrollIntoView({ block: "nearest" });
  },
  true,
);
function optionRow(title, selected, sub = "", symbol = "") {
  return `<button type="button" aria-pressed="${selected}">${symbol}<span class="option-text">${esc(title)}</span>${sub ? `<small>${esc(sub)}</small>` : ""}${selected ? icon("tick") : ""}</button>`;
}
function choiceMenu(
  anchor,
  choices,
  value,
  onChoose,
  { width, right = false, search = "", people = false } = {},
) {
  const { panel, place } = menuAt(anchor, width, right);
  panel.innerHTML =
    (search
      ? `<div class="menu-search flex">${icon("search")}<input placeholder="${esc(search)}" aria-label="${esc(search)}"></div>`
      : "") + '<div class="choices"></div>';
  const list = panel.querySelector(".choices");
  const filter = panel.querySelector("input");
  function fill(text = "") {
    const q = text.trim().toLowerCase();
    const visible = choices.filter((c) =>
      (c.title + " " + c.value).toLowerCase().includes(q),
    );
    list.innerHTML =
      visible
        .map((c) =>
          optionRow(
            c.title,
            c.value === value,
            c.sub,
            people ? icon("person") : "",
          ),
        )
        .join("") || '<small class="menu-empty">没有匹配项</small>';
    list.querySelectorAll("button").forEach(
      (button, i) =>
        (button.onclick = () => {
          closeMenu();
          onChoose(visible[i].value);
        }),
    );
    list.scrollTop = 0;
    place();
  }
  fill();
  if (filter) {
    filter.oninput = () => fill(filter.value);
    filter.focus({ preventScroll: true });
  }
  return fill;
}
function enhanceSelect(select) {
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "select-trigger";
  trigger.setAttribute(
    "aria-label",
    select.getAttribute("aria-label") ||
      select.parentElement.firstChild.textContent,
  );
  trigger.setAttribute("aria-haspopup", "true");
  trigger.dataset.field = select.name || select.id;
  select.hidden = true;
  select.after(trigger);
  const update = () => {
    const label = select.selectedOptions[0]?.textContent || "";
    trigger.classList.toggle("placeholder", !label);
    trigger.innerHTML = `<span class="truncate">${esc(label || "请选择")}</span>${icon("down")}`;
  };
  update();
  select.addEventListener("input", update);
  select.addEventListener("invalid", (e) => {
    e.preventDefault();
    trigger.focus();
    const message = modal.querySelector('[role="alert"]');
    if (message)
      message.textContent =
        "请选择" + trigger.getAttribute("aria-label").replace("*", "").trim();
  });
  trigger.onclick = () => {
    if (activeMenu?.anchor === trigger) return closeMenu();
    const choices = [...select.options]
      .filter((o) => !o.hidden && (!select.required || o.value))
      .map((o) => ({ title: o.textContent || "清除选择", value: o.value }));
    choiceMenu(
      trigger,
      choices,
      select.value,
      (value) => {
        select.value = value;
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
        trigger.focus({ preventScroll: true });
      },
      {
        width: select.closest("dialog")
          ? 0
          : Math.max(trigger.offsetWidth, 152),
        right: !select.closest("dialog"),
        search: choices.length > 8 ? "搜索选项" : "",
      },
    );
  };
}
function enhanceSuggestion(input) {
  const person = input.hasAttribute("data-person");
  const choices = person
    ? people.map((p) => ({
        title: p.name || p.member,
        sub: p.name && p.name !== p.member ? p.member : "",
        value: p.member,
      }))
    : JSON.parse(input.dataset.suggestions).map((value) => ({
        title: value,
        value,
      }));
  const box = document.createElement("span");
  box.className = "combo";
  input.before(box);
  box.append(input);
  input.autocomplete = "off";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "false");
  input.placeholder = person ? "搜索姓名或输入成员编号" : "选择或输入";
  box.insertAdjacentHTML("beforeend", icon("down"));
  const caption = document.createElement("span");
  caption.className = "person-label";
  box.append(caption);
  function update() {
    const name = person && choices.find((c) => c.value === input.value)?.title;
    caption.textContent =
      name && name !== input.value ? name + " · " + input.value : "";
    box.classList.toggle("named", !!caption.textContent);
  }
  update();
  let filter;
  function open() {
    if (!choices.length || activeMenu?.anchor === input) return;
    filter = choiceMenu(
      input,
      choices,
      input.value,
      (value) => {
        input.value = value;
        update();
        input.dispatchEvent(new Event("change", { bubbles: true }));
        input.closest("form").oninput?.();
        input.blur();
      },
      { people: person },
    );
  }
  input.onfocus = () => {
    if (!input.matches(":focus-visible")) return;
    open();
  };
  input.onclick = open;
  input.oninput = () => {
    update();
    open();
    filter?.(input.value);
  };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" && !activeMenu) {
      e.preventDefault();
      open();
    }
  };
}
function bindUpload(form) {
  const all = [...form.querySelectorAll('input[type="file"]')];
  if (!all.length) return;
  function setFiles(input, files) {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const list = input.closest(".upload").querySelector(".uploads");
    list.replaceChildren();
    files.forEach((file, i) => {
      const row = document.createElement("div");
      row.className = "file-row flex";
      row.innerHTML =
        icon("paperclip") +
        `<span class="truncate">${esc(file.name)}</span><small>${Math.max(1, Math.round(file.size / 1024))} KB</small><button type="button" class="spacer" aria-label="移除附件">${icon("close")}</button>`;
      row.querySelector("button").onclick = () =>
        setFiles(
          input,
          [...input.files].filter((_, n) => n !== i),
        );
      list.append(row);
    });
  }
  function add(input, files, previous = [...input.files]) {
    const accepted = [...files].filter(
      (f) => !input.accept || input.accept.split(",").includes(f.type),
    );
    setFiles(input, previous.concat(accepted));
    if (accepted.length !== files.length)
      form.querySelector('[role="alert"]').textContent =
        "截图仅支持 PNG、JPEG、GIF 和 WebP";
  }
  for (const input of all) {
    const zone = input.closest(".upload");
    // Choose with a separate input so cancelling or adding doesn't discard earlier files.
    zone.querySelector("button").onclick = () => {
      const picker = document.createElement("input");
      picker.type = "file";
      picker.multiple = true;
      picker.accept = input.accept;
      picker.onchange = () => {
        add(input, picker.files);
        zone.scrollIntoView({ block: "nearest" });
      };
      picker.click();
    };
    input.onchange = () => setFiles(input, [...input.files]);
    zone.ondragover = (e) => {
      e.preventDefault();
      zone.classList.add("dragging");
    };
    zone.ondragleave = () => zone.classList.remove("dragging");
    zone.ondrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove("dragging");
      add(input, e.dataTransfer.files);
    };
  }
  const images = all.find((input) => input.accept);
  form.onpaste = (e) => {
    if (images && e.clipboardData.files.length) {
      e.preventDefault();
      add(images, e.clipboardData.files);
    }
  };
  form.ondragover = (e) => e.preventDefault();
  form.ondrop = (e) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    for (const input of all) {
      const subset = files.filter(
        (f) =>
          (f.type.startsWith("image/") && images
            ? images
            : all.find((x) => !x.accept)) === input,
      );
      if (subset.length) add(input, subset);
    }
  };
}
function enhanceForm(form) {
  form.querySelectorAll("select").forEach(enhanceSelect);
  form
    .querySelectorAll("[data-person],[data-suggestions]")
    .forEach(enhanceSuggestion);
  bindUpload(form);
  const draft = form.querySelector(
    '[data-action="save"],[data-action^="draft:"]',
  );
  if (draft) {
    form.classList.add("long-form");
    draft.className = "save-draft";
    form.querySelector("footer").prepend(draft);
  }
}
