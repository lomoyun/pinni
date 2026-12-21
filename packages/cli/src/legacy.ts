import fs from "node:fs";
import { entries, filePath, hash, json, LiteError, normalize, object, readText, type JsonObject, type LegacyDirectory } from "@pinni/core";

const SETTINGS = [".claude/settings.json", ".codex/hooks.json", ".cursor/hooks.json", ".pi/settings.json"];
const LEGACY_COMMAND = /(?:^|[^\w.-])(?:(?:tll|trellis-lite|trellis)\s+(?:init|task|session|context|guide|hook|checkpoint|handoff|update|status|policy|recall|read|recover)\b|\/(?:trellis|tll)(?::|-)[\w-]+)|\.(?:trellis|tll)[\\/]scripts[\\/]/i;
const LEGACY_PATH = /\.(?:trellis|tll)[\\/](?:workflow\.md|project\.md|spec\b|tasks\b|workspace\b|scripts\b)/i;
const IMPERATIVE = /必须|务必|强制|要求|遵守|遵循|按照|执行|运行|使用|读取|阅读|查阅|参考|加载|先读|遵照|按\s*[\x60.]|\b(?:read|follow|consult|load|use|run|execute|must|required)\b/i;
const HISTORY = /历史(?:上|说明|记录|介绍|[：:])|示例|例如|曾(?:经|用|使用|执行)|以前|过去|原先|旧版曾|迁移(?:说明|自|前曾|指南)|不再|已废弃|\b(?:history|example|formerly|previously|deprecated|migrated|migration|used to|no longer|do not use)\b/i;

interface Position { path: string; line: number; text: string }
interface Block extends Position { start: number; end: number }
export interface Rules { block?: Block; directives: Position[] }
export type Reader = (key: string) => string | null;

/** Only complete, non-nested blocks have a safe boundary. Examples are not instructions. */
export function scanRules(path: string, text: string): Rules {
  const result: Rules = { directives: [] };
  const seen = new Set<string>();
  let opening: { name: string; start: number; line: number } | undefined;
  let fence = "";
  let offset = 0;
  const malformed = (): never => { throw new LiteError("TEMPLATE_CONFLICT", path + "：受管标记损坏、嵌套或重复，请先修复边界。"); };
  for (const [index, raw] of text.split("\n").entries()) {
    const start = offset;
    offset += raw.length + 1;
    const line = raw.trim();
    if (fence) {
      if (line.startsWith(fence) && !line.slice(fence.length).replaceAll(fence[0], "").trim()) fence = "";
      continue;
    }
    const marker = /^(\x60{3,}|~{3,})/.exec(line);
    if (marker) { fence = marker[1]; continue; }
    if (/<!--\s*(?:TLL|TRELLIS(?:-LITE)?|PINNI)\s*(?::|START|END)/i.test(line)) {
      const match = /^<!-- (TLL|TRELLIS|TRELLIS-LITE|PINNI):(START|END) -->$/.exec(line);
      if (!match) return malformed();
      const name = match[1];
      const kind = name === "PINNI" ? "pinni" : "legacy";
      if (match[2] === "START") {
        if (opening || seen.has(kind)) return malformed();
        seen.add(kind);
        opening = { name, start: start + raw.indexOf(line), line: index + 1 };
      } else {
        if (opening?.name !== name) return malformed();
        const end = start + raw.indexOf(line) + line.length;
        if (kind === "legacy") result.block = { path, line: opening.line, text: text.slice(opening.start, end), start: opening.start, end };
        opening = undefined;
      }
      continue;
    }
    if (opening || line.startsWith(">") || HISTORY.test(line)) continue;
    if (LEGACY_COMMAND.test(line) || (LEGACY_PATH.test(line) || /\b(?:Trellis(?: Lite)?|TLL)\b/i.test(line)) && IMPERATIVE.test(line)) {
      result.directives.push({ path, line: index + 1, text: line });
    }
  }
  if (opening) malformed();
  return result;
}

export function legacyRules(root: string): Rules[] {
  return ["AGENTS.md", "CLAUDE.md"].map((path) => scanRules(path, readText(root, path) ?? ""));
}

export function legacyTools(root: string): string[] {
  return [".cursor/rules/tll.mdc", ".cursor/rules/trellis-lite.mdc", ...SETTINGS].filter((key) => {
    const text = readText(root, key);
    if (text === null || key.endsWith(".mdc")) return text !== null;
    if (key === ".pi/settings.json") return /"\.\/extensions\/trellis(?:\/index\.ts)?"/.test(text);
    return /"command"\s*:\s*"[^"]*?(?<![\w.-])(?:tll|trellis-lite)\s+hook(?![\w-])/.test(text);
  });
}

export function detachRules(rules: Rules[], read: Reader, changes: Map<string, string | null>, hashes: JsonObject, legacyHashes: JsonObject): string[] {
  const review: string[] = [];
  for (const { block, directives } of rules) {
    if (directives.length) {
      if (directives[0].path === "CLAUDE.md") throw new LiteError("TEMPLATE_CONFLICT", "CLAUDE.md 含未受管的旧指令，请手动核对后重试。");
      review.push("AGENTS.md 含区块外的旧工作流，请保留真实约束并整理旧命令。");
    }
    if (!block) continue;
    const key = block.path;
    const text = read(key) ?? "";
    const expected = hashes[key + "#block"];
    const legacy = legacyHashes[key];
    const owned = expected !== undefined ? expected === hash(block.text)
      : typeof legacy === "string" && (legacy === hash(text) || legacy === hash(block.text + "\n"));
    if (!owned) {
      const message = key + "：旧受管段已被修改或缺少版本记录。请先将自定义内容合并到区块外，移除旧区块及标记后重试。";
      if (key !== "AGENTS.md") throw new LiteError("TEMPLATE_CONFLICT", message);
      review.push(message + "也可提交 --proposal 说明每条自定义规则的去向。");
    } else changes.set(key, text.slice(0, block.start) + text.slice(block.end));
  }
  return review;
}

function cleanHooks(items: unknown, key: string, checkRuntime: (key: string) => void): JsonObject[] {
  if (!Array.isArray(items)) throw new Error(`Hook 格式异常：${key}`);
  return items.flatMap((raw) => {
    const item = object(raw);
    if (Array.isArray(item.hooks)) {
      if (item.command !== undefined) throw new Error(`请手动拆分混合 Hook：${key}`);
      const hooks = cleanHooks(item.hooks, key, checkRuntime);
      return hooks.length || !item.hooks.length ? [{ ...item, hooks }] : [];
    }
    if (typeof item.command !== "string") return [item];
    const command = item.command.trim();
    if (/^(?:tll|trellis-lite)[ \t]+hook(?:[ \t]+--platform(?:=|[ \t]+)(?:codex|claude|cursor))?$/.test(command)) return [];
    const script = /^(?:python(?:3)?(?:\.exe)?|py(?: -3)?)[ \t]+(?:\.\/)?(\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-workflow-state|inject-subagent-context|inject-shell-session-context)\.py)$/.exec(command);
    if (script) {
      checkRuntime(script[1]);
      return [];
    }
    if (/(?:^|[^\w.-])(?:tll|trellis-lite)\s+hook(?![\w-])|\.(?:claude|codex|cursor)\/hooks\/(?:session-start|inject-[\w-]+)\.py/.test(command)) {
      throw new Error(`请手动拆分混合 Hook：${key}`);
    }
    return [item];
  });
}

export function detachTools(root: string, source: LegacyDirectory | null, read: Reader, changes: Map<string, string | null>, legacyHashes: JsonObject): void {
  for (const name of ["tll", "trellis-lite"]) {
    const key = `.cursor/rules/${name}.mdc`;
    const text = read(key);
    if (text === null) continue;
    if (normalize(text) !== "---\nalwaysApply: true\n---\nRead AGENTS.md for portable task context and handoff.\n") throw new Error(`请保留或手动合并自定义规则：${key}`);
    changes.set(key, null);
  }
  for (const [raw, expected] of Object.entries(legacyHashes)) {
    if (!source) continue;
    const key = raw.replace(/^\.trellis\//, `${source}/`);
    if (typeof expected !== "string" || !/^\.[^/]+\/(?:skills|agents|hooks|commands|plugins|extensions|scripts|workflows|droids|prompts)\//.test(key)) continue;
    const text = read(key);
    if (text === null) continue;
    if (!/^\.(?:tll|trellis|agents|claude|codex|cursor|opencode|pi|omp)\//.test(key) || hash(text) !== expected) throw new Error(`请手动检查旧运行时：${key}`);
    changes.set(key.replace(/^\.(?:trellis|tll)\//, ".pinni/"), null);
  }
  // 仅清理失效的注册项或已核验、即将移除的旧运行时，不能仅凭脚本名判断归属。
  const checkRuntime = (key: string): void => {
    const stat = fs.lstatSync(filePath(root, key), { throwIfNoEntry: false });
    if (!stat || changes.get(key) === null) return;
    if (key === ".pi/extensions/trellis" && stat.isDirectory()
        && entries(root, key).every((entry) => changes.get(`${key}/${entry.name}`) === null)) return;
    throw new Error(`${key}：无法确认是旧版受管脚本。请先将自定义 Hook 或扩展移至独立路径并更新注册项，再重试。`);
  };
  for (const key of SETTINGS) {
    const text = read(key);
    if (!text) continue;
    const data = object(JSON.parse(text));
    const before = json(data);
    if (key === ".pi/settings.json") {
      if (Array.isArray(data.extensions)) data.extensions = data.extensions.filter((value) => {
        if (value !== "./extensions/trellis/index.ts" && value !== "./extensions/trellis") return true;
        checkRuntime(`.pi/${value.slice(2)}`);
        return false;
      });
    } else if (data.hooks) {
      const hooks = object(data.hooks);
      for (const [event, items] of Object.entries(hooks)) hooks[event] = cleanHooks(items, key, checkRuntime);
    }
    if (before !== json(data)) changes.set(key, json(data));
  }
}
