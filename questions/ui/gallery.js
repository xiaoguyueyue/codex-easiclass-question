// Signed file URLs stay in the ticket view. Only load raster images from
// the same HTTPS origin as the ticket; other attachments remain links.
function attachmentList(ticket, files) {
  const photos = [],
    links = [];
  for (const [index, file] of files.entries()) {
    const url = URL.canParse(file.url) ? new URL(file.url) : null;
    const name = file.name || "附件";
    const raster = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
    if (
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      ticket.url?.startsWith(url.origin + "/") &&
      [name, url.pathname, url.searchParams.get("filename")].some((s) =>
        raster.test(s),
      )
    ) {
      photos.push(`<button type="button" class="thumbnail" data-photo="${index}" title="${esc(name)}" aria-label="放大查看 ${esc(name)}">
        <img loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="${esc(name)}" src="${esc(url.href)}">
      </button>`);
    } else links.push(btn(icon("link") + esc(name), "file:" + index, "sub"));
  }
  return (
    (photos.length ? `<div class="photos">${photos.join("")}</div>` : "") +
    links.join("")
  );
}

// Preserve access to the original link if a signed URL expires or the
// desktop host disallows displaying it inline.
main.addEventListener(
  "error",
  (e) => {
    const button = e.target.closest?.(".thumbnail");
    if (!button) return;
    button.dataset.action = "file:" + button.dataset.photo;
    delete button.dataset.photo;
    button.classList.add("unavailable");
    button.setAttribute("aria-label", "打开原图 " + button.title);
    button.innerHTML = icon("link") + "打开原图";
  },
  true,
);

main.addEventListener("click", (e) => {
  const button = e.target.closest("[data-photo]");
  if (!button) return;
  const images = Array.from(main.querySelectorAll("[data-photo] img"));
  let current = images.indexOf(button.querySelector("img"));
  if (current < 0) return;
  const viewer = document.createElement("dialog");
  viewer.className = "lightbox";
  viewer.setAttribute("aria-label", "图片预览");
  viewer.innerHTML = `<div class="flex">
    <span class="truncate"></span><small></small>
    <button class="spacer sub" data-original>原图 ↗</button>
    <button aria-label="关闭预览" data-dismiss>${icon("close")}</button>
  </div>
  <div class="stage"><img referrerpolicy="no-referrer"></div>
  ${images.length > 1 ? ' <button aria-label="上一张" class="prev">' + icon("back") + '</button><button aria-label="下一张" class="next">' + icon("back") + "</button>" : ""}`;
  const stage = viewer.querySelector(".stage"),
    full = stage.querySelector("img");
  function show(step) {
    current = (current + step + images.length) % images.length;
    const image = images[current];
    stage.classList.remove("zoom");
    full.src = image.src;
    full.alt = image.alt;
    viewer.querySelector("span").textContent = image.alt;
    viewer.querySelector("small").textContent =
      current + 1 + " / " + images.length;
  }
  viewer.onclick = (e) => {
    if (
      e.target === viewer ||
      e.target === stage ||
      e.target.closest("[data-dismiss]")
    )
      viewer.close();
    else if (e.target === full) stage.classList.toggle("zoom");
    else if (e.target.closest(".prev")) show(-1);
    else if (e.target.closest(".next")) show(1);
    else if (e.target.closest("[data-original]"))
      void call("visit", { url: full.src }).catch((err) => {
        viewer.close();
        error(err);
      });
  };
  viewer.onkeydown = (e) => {
    if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      show(e.key === "ArrowLeft" ? -1 : 1);
    }
  };
  viewer.onclose = () => viewer.remove();
  document.body.append(viewer);
  show(0);
  viewer.showModal();
});
