import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { LiteError } from "./model.js";

export function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function hash(text: string): string {
  return createHash("sha256").update(normalize(text)).digest("hex");
}

export function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function canonicalJson(value: unknown): string {
  function sorted(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(sorted);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, content]) => [key, sorted(content)]));
    return item;
  }
  return JSON.stringify(sorted(value));
}

export function safeName(value: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(value) || /[. ]$/.test(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
    throw new LiteError("UNSAFE_PATH", `Invalid portable name: ${value}`);
  }
  return value;
}

export function relativeKey(value: string): string {
  const key = value.replace(/\\/g, "/");
  if (key.startsWith("/") || key.split("/").some((part) => !part || part === "." || part === ".." || part.includes(":")) || [...key].some((char) => char.charCodeAt(0) < 32)) {
    throw new LiteError("UNSAFE_PATH", `Expected a relative path: ${value}`);
  }
  if (key.split("/").some((part) => part.toLowerCase() === ".git")) throw new LiteError("UNSAFE_PATH", "Git internals are not project records");
  return key;
}

/** 拒绝所有链接组件；共享文件不依赖本机链接目标。 */
export function filePath(root: string, key: string): string {
  const base = fs.realpathSync(root);
  let target = base;
  for (const part of relativeKey(key).split("/")) {
    target = path.join(target, part);
    try {
      if (fs.lstatSync(target).isSymbolicLink()) throw new LiteError("UNSAFE_PATH", `Symlink refused: ${key}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return target;
}

/** @internal 任务仅保存规范化路径。每次绑定或加载时重新检查文件及所有父目录。 */
export function specFile(root: string, key: string): string | null {
  const parts = relativeKey(key).split("/");
  if (!key.startsWith(".pinni/spec/") || !/\.md$/i.test(key) || parts.some((part) => /[. ]$/.test(part))) {
    throw new LiteError("UNSAFE_PATH", `Expected a Markdown file under .pinni/spec/: ${key}`);
  }
  // Windows 将“普通文件下的子路径”也报为 ENOENT。逐级 lstat 区分缺失和非法路径，且不跟随链接。
  let target = fs.realpathSync(root);
  for (const [i, part] of parts.entries()) {
    target = path.join(target, part);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return null;
    if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new LiteError("UNSAFE_PATH", `Expected a regular spec file without links: ${key}`);
    }
  }
  return target;
}

export function readText(root: string, key: string): string | null {
  try {
    return fs.readFileSync(filePath(root, key), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function writeAtomic(root: string, key: string, content: string): void {
  const target = filePath(root, key);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temp, "wx", 0o600);
    fs.writeFileSync(descriptor, content, "utf8");
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temp, target);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(temp, { force: true });
  }
}

export function entries(root: string, key: string): fs.Dirent[] {
  const target = filePath(root, key);
  return fs.existsSync(target) ? fs.readdirSync(target, { withFileTypes: true }) : [];
}

export function localIgnore(text: string): string {
  if (normalize(text).split("\n").includes("/.local/")) return text;
  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}/.local/\n`;
}

export function withLock<T>(root: string, name: string, action: () => T): T {
  const key = `.pinni/.local/locks/${safeName(name)}.lock`;
  return withFileLock(root, () => key, () => {
    const ignoreKey = ".pinni/.gitignore";
    const ignored = readText(root, ignoreKey) ?? "";
    const desired = localIgnore(ignored);
    if (desired !== ignored) writeAtomic(root, ignoreKey, desired);
    return action();
  });
}

/** 初始化和恢复由事务维护忽略规则。目录迁移时锁随目录一起移动。 */
export function withFileLock<T>(root: string, location: () => string, action: () => T): T {
  const key = location();
  const target = filePath(root, key);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.writeFileSync(target, json({ pid: process.pid, at: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new LiteError("LOCKED", `${key}: another writer or interrupted process; inspect before removing the lock`);
    throw error;
  }
  try {
    return action();
  } finally {
    fs.unlinkSync(filePath(root, location()));
  }
}
