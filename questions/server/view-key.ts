import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Codex caches the rendered resource across stdio restarts. Different windows
// can also read the page and dispatch its tool calls through separate workers.
export function viewKey(root: string): string {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, "view.key");
  function read() {
    const fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = fstatSync(fd);
      if (
        !info.isFile() ||
        info.size !== 36 ||
        info.mode & 0o077 ||
        info.uid !== process.getuid?.()
      )
        throw Error("问题页面校验文件无效或权限异常");
      const key = readFileSync(fd, "utf8");
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key))
        throw Error("问题页面校验文件无效");
      return key;
    } finally {
      closeSync(fd);
    }
  }

  try {
    return read();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  // Publish only a complete file, without replacing another worker's key.
  const temp = join(root, ".view-" + randomUUID());
  writeFileSync(temp, randomUUID(), { flag: "wx", mode: 0o600 });
  try {
    linkSync(temp, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    unlinkSync(temp);
  }
  return read();
}
