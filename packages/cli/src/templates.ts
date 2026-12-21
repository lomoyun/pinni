import { checkWriteParents, hash, json, LiteError, localIgnore, localUserFiles, normalize, object, projectSource, readConfig, readText, transact, withFileLock, type Change, type JsonObject } from "@pinni/core";
import { ENTRY, HOOK_PLATFORMS, PLATFORMS, hookConfig } from "./platforms.js";

const MANIFEST = ".pinni/.pinni-templates.json";
const START = "<!-- PINNI:START -->";
const END = "<!-- PINNI:END -->";
const POINTER = `${START}\n${ENTRY}${END}`;
const BASE: Record<string, string> = {
  ".pinni/config.yaml": "schemaVersion: 1\nproduct: pinni\ncontextBudget: 16384\nautoCommit: off\n",
  ".pinni/project.md": "# 项目说明\n\n只记录项目背景、验证命令，以及代码表面看不出的全局开发要求与硬约束；\n不重复抄写代码或目录结构。\n",
  ".pinni/.gitignore": "/.local/\n",
};

interface TemplateManifest {
  schemaVersion: 1;
  hashes: Record<string, string>;
  platforms: string[];
  hooks: string[];
  rootGitignore?: boolean;
}
export interface InstallPlan { changes: Change[]; conflicts: string[]; warnings: string[] }

type Reader = (key: string) => string | null;
export function readManifest(read: Reader): TemplateManifest {
  const text = read(MANIFEST);
  if (text === null) return { schemaVersion: 1, hashes: {}, platforms: [], hooks: [] };
  let data: JsonObject;
  let hashes: JsonObject;
  try {
    data = object(JSON.parse(text));
    hashes = object(data.hashes);
  } catch {
    throw new LiteError("INVALID_MANIFEST", `${MANIFEST}: 需要包含 hashes 的 JSON 对象`);
  }
  const { platforms, hooks, rootGitignore } = data;
  if (data.schemaVersion !== 1 || !Array.isArray(platforms) || !platforms.every((id) => PLATFORMS.includes(id))
      || !Array.isArray(hooks) || !hooks.every((id) => HOOK_PLATFORMS.includes(id) && platforms.includes(id))) {
    throw new LiteError("INVALID_MANIFEST", `${MANIFEST}: 模板版本、平台或 Hook 列表无效`);
  }
  if (!Object.values(hashes).every((item) => typeof item === "string" && /^[a-f0-9]{64}$/.test(item))) {
    throw new LiteError("INVALID_MANIFEST", `${MANIFEST}: hashes 中的版本值无效`);
  }
  if (rootGitignore !== undefined && typeof rootGitignore !== "boolean") {
    throw new LiteError("INVALID_MANIFEST", `${MANIFEST}: rootGitignore 必须为布尔值`);
  }
  return data as unknown as TemplateManifest;
}

function mergePointer(text: string, block: string, expectedHash?: string, opening = START, closing = END): string {
  const start = text.indexOf(opening);
  const end = text.indexOf(closing);
  if (start < 0 && end < 0) {
    const separator = !text || text.endsWith("\n") ? "" : "\n";
    return `${text}${separator}${block}\n`;
  }
  if (start < 0 || end < start || text.lastIndexOf(opening) !== start || text.lastIndexOf(closing) !== end) {
    throw new LiteError("TEMPLATE_CONFLICT", "Malformed PINNI managed block");
  }
  const current = text.slice(start, end + closing.length);
  if (normalize(current) === block) return text;
  if (hash(current) !== expectedHash) throw new LiteError("TEMPLATE_CONFLICT", "Modified managed block; preserve or merge the local changes before update");
  return text.slice(0, start) + block + text.slice(end + closing.length);
}

const IGNORE_START = "# >>> PINNI:START >>>";
const IGNORE_END = "# <<< PINNI:END <<<";
const IGNORE_BLOCK = `${IGNORE_START}\n.pinni/.local/\n${IGNORE_END}`;

export function mergeGitignoreBlock(text: string, expectedHash?: string): string {
  if (!text.includes(IGNORE_START) && !text.includes(IGNORE_END)) {
    if (expectedHash) throw new LiteError("TEMPLATE_CONFLICT", "Missing managed .gitignore block");
    const rules = normalize(text).split("\n").filter((line) => /^!?\/?\.pinni\/\.local\/? *$/.test(line));
    if (rules.length && !rules.at(-1)?.startsWith("!")) return text;
  }
  return mergePointer(text, IGNORE_BLOCK, expectedHash, IGNORE_START, IGNORE_END);
}

function mergeHooks(read: Reader, platform: string): { path: string; text: string } {
  const config = hookConfig(platform);
  const old = read(config.path);
  const data = old === null ? {} : object(JSON.parse(old));
  const hooks = data.hooks === undefined ? {} : object(data.hooks);
  const list = hooks[config.event] ?? [];
  if (!Array.isArray(list)) throw new LiteError("CONFLICT", `${config.path}: invalid hook list`);
  const duplicate = list.some((entry: unknown) => JSON.stringify(entry) === JSON.stringify(config.item));
  if (!duplicate) list.push(config.item);
  hooks[config.event] = list;
  data.hooks = hooks;
  if (platform === "cursor" && data.version === undefined) data.version = 1;
  return { path: config.path, text: json(data) };
}

export interface InstallOptions { platforms?: string[]; hooks?: boolean; user?: string; rootGitignore?: boolean; dryRun?: boolean }

export function planInstall(root: string, options: InstallOptions = {}, load: Reader = (key) => readText(root, key)): InstallPlan {
  // 合并内容与事务 before 必须来自同一次读取。
  const originals = new Map<string, string | null>();
  const read: Reader = (key) => {
    if (!originals.has(key)) originals.set(key, load(key));
    return originals.get(key) ?? null;
  };
  const manifest = readManifest(read);
  const platforms = [...new Set([...manifest.platforms, ...(options.platforms ?? [])])];
  for (const item of platforms) if (!PLATFORMS.some((id) => id === item)) throw new LiteError("INVALID_PLATFORM", item);
  const plan: InstallPlan = { changes: [], conflicts: [], warnings: [] };
  const desired: Record<string, string> = {};
  for (const [key, template] of Object.entries(BASE)) {
    const old = read(key);
    // 仅修复 /.local/，不把用户自己的规则登记为受管模板版本。
    const text = key === ".pinni/.gitignore" ? localIgnore(old ?? template) : template;
    // 配置和项目说明由用户维护，不以模板升级覆盖。
    if (key !== ".pinni/.gitignore" && old !== null && old !== text && manifest.hashes[key] !== hash(old)) continue;
    desired[key] = text;
    if (text === template) manifest.hashes[key] = hash(template);
  }
  desired["AGENTS.md"] = mergePointer(read("AGENTS.md") ?? "", POINTER, manifest.hashes["AGENTS.md#block"]);
  manifest.hashes["AGENTS.md#block"] = hash(POINTER);
  manifest.rootGitignore = options.rootGitignore ?? manifest.rootGitignore ?? true;
  if (manifest.rootGitignore) {
    const key = ".gitignore#block";
    desired[".gitignore"] = mergeGitignoreBlock(read(".gitignore") ?? "", manifest.hashes[key]);
    if (desired[".gitignore"].includes(IGNORE_START)) manifest.hashes[key] = hash(IGNORE_BLOCK);
  } else delete manifest.hashes[".gitignore#block"];
  for (const platform of platforms) addPlatform(read, platform, { desired, plan, hashes: manifest.hashes, hooks: options.hooks === true || manifest.hooks.includes(platform) });
  manifest.platforms = platforms;
  if (options.hooks) manifest.hooks = [...new Set([...manifest.hooks, ...platforms.filter((item) => HOOK_PLATFORMS.includes(item))])];
  desired[MANIFEST] = json(manifest);
  if (options.user !== undefined) Object.assign(desired, localUserFiles(options.user));
  for (const [path, after] of Object.entries(desired)) {
    const before = read(path);
    if (before !== after) plan.changes.push({ path, before, after });
  }
  return plan;
}

function addPlatform(read: Reader, platform: string, state: { desired: Record<string, string>; plan: InstallPlan; hashes: Record<string, string>; hooks: boolean }): void {
  if (platform === "claude") {
    const block = `${START}\n请阅读 AGENTS.md，按项目约定协作和交接。\n${END}`;
    state.desired["CLAUDE.md"] = mergePointer(read("CLAUDE.md") ?? "", block, state.hashes["CLAUDE.md#block"]);
    state.hashes["CLAUDE.md#block"] = hash(block);
  }
  if (platform === "cursor") {
    const key = ".cursor/rules/pinni.mdc";
    const text = "---\nalwaysApply: true\n---\n请阅读 AGENTS.md，按项目约定协作和交接。\n";
    const old = read(key);
    if (old === null || old === text) state.desired[key] = text;
    else state.plan.conflicts.push(`Custom platform rule: ${key}`);
  }
  if (!state.hooks || !HOOK_PLATFORMS.includes(platform)) return;
  const config = mergeHooks(read, platform);
  state.desired[config.path] = config.text;
  state.plan.warnings.push(`${platform}: hook needs pinni on the host PATH and host approval; shared-entry fallback remains available. Live host not verified.`);
}

export function install(root: string, options: InstallOptions = {}): JsonObject {
  readConfig(root);
  const plan = planInstall(root, options);
  for (const item of plan.changes) checkWriteParents(root, item.path);
  if (options.dryRun) return { schemaVersion: 1, ...plan };
  if (plan.conflicts.length) throw new LiteError("TEMPLATE_CONFLICT", plan.conflicts.join("\n"));
  return withFileLock(root, () => ".pinni/.local/locks/project.lock", () => {
    if (projectSource(root, true)) throw new LiteError("CONFLICT", "请先运行 pinni init 预览迁移");
    const tx = transact(root, plan.changes);
    return { schemaVersion: 1, changed: plan.changes.map((item) => item.path), warnings: plan.warnings, transaction: tx.id, ...(options.user === undefined ? {} : { user: options.user }) };
  });
}
