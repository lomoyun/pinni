import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { parse, stringify } from "yaml";
import { entries, filePath, hash, json, normalize, readText, relativeKey, safeName, withFileLock, writeAtomic } from "./files.js";
import { LiteError, metadata, object } from "./model.js";
import { completeTransaction, readTransaction, stageTransaction, transact, type Change, type Transaction } from "./transactions.js";

export type LegacyDirectory = ".tll" | ".trellis";
export interface DirectoryMove { from: string; to: string }
const target = ".pinni";
const lock = ".local/locks/project.lock";
const journal = ".local/pinni-migration.json";

// Windows 把普通文件下的路径也报为 ENOENT，不能仅凭 readText 返回 null 就认为可新建。
export function checkWriteParents(root: string, key: string): void {
  let parent = "";
  for (const part of relativeKey(key).split("/").slice(0, -1)) {
    parent = parent ? `${parent}/${part}` : part;
    const stat = fs.lstatSync(filePath(root, parent), { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error(`无法写入 ${key}：父路径 ${parent} 不是目录，请先移走同名文件`);
  }
}

export function projectSource(root: string, locked = false): LegacyDirectory | null {
  const exists = (key: string): boolean => fs.existsSync(filePath(root, key));
  const dirs = ([".tll", ".trellis", target] as const).filter(exists);
  if (dirs.length > 1) throw new LiteError("CONFLICT", `目录冲突：${dirs.join("、")}。请备份并核对来源，只保留一套框架后重试。`);
  const dir = dirs[0] ?? target;
  checkWriteParents(root, `${dir}/${lock}`);
  const locks = entries(root, `${dir}/.local/locks`).filter((entry) => !locked || entry.name !== "project.lock");
  if ([".tll-migrate.lock", ".trellis-migrate.lock", ".pinni-migrate.lock"].some(exists) || locks.length) {
    throw new LiteError("LOCKED", "存在写锁，请先停止旧写入者并检查锁，不要移除活跃锁。");
  }
  if (exists(`${dir}/${journal}`)) {
    if (dir !== target) throw new LiteError("MIGRATION_PENDING", `目录迁移中断，请按 ${dir}/${journal} 核对并还原旧目录内的移动。`);
    const record = object(JSON.parse(readText(root, `${dir}/${journal}`) ?? "null"));
    const tx = readTransaction(root, String(record.transaction));
    if (tx.state === "rolled-back") throw new LiteError("MIGRATION_PENDING", `内容已回滚，请按 ${dir}/${journal} 还原目录。`);
  }
  const transactions = `${dir}/.local/transactions`;
  for (const entry of entries(root, transactions)) {
    const key = `${transactions}/${entry.name}`;
    const tx = object(JSON.parse(readText(root, key) ?? "null"));
    if (tx.state !== "applied" && tx.state !== "rolled-back") {
      const advice = dir === target ? `核对后运行 pinni recover ${entry.name.replace(/\.json$/, "")}` : "请用旧 CLI 恢复";
      throw new LiteError("TRANSACTION_PENDING", `未完成事务：${key}，${advice}`);
    }
  }
  return dir === target ? null : dir;
}

// 目录整体改名，预检也必须覆盖未参与转换的附件、历史记录和隐藏文件。
export function legacyFiles(root: string, dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of entries(root, dir)) {
    const key = `${dir}/${entry.name}`;
    const path = filePath(root, key);
    if (entry.isDirectory()) Object.assign(files, legacyFiles(root, key));
    else if (!entry.isFile()) throw new LiteError("UNSAFE_PATH", `不支持的文件：${key}`);
    else if (key !== ".tll/" + lock && key !== ".trellis/" + lock) {
      files[key] = /\.(?:md|json|yaml|yml|jsonl)$/i.test(key) ? hash(fs.readFileSync(path, "utf8")) : attachmentRevision(path);
    }
  }
  return files;
}

function attachmentRevision(path: string): string {
  const stream = createHash("sha256");
  const data = Buffer.allocUnsafe(64 * 1024);
  const fd = fs.openSync(path, "r");
  try {
    let size: number;
    while ((size = fs.readSync(fd, data)) > 0) stream.update(data.subarray(0, size));
    return stream.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

export function legacyChanges(root: string, source: LegacyDirectory): Map<string, string | null> {
  const changes = new Map<string, string | null>();
  convertTasks(root, source, changes);
  const config = readText(root, `${source}/config.yaml`);
  if (config !== null) {
    const old = object(parse(config) ?? {});
    const backup = `history/${source.slice(1)}-config.yaml`;
    const saved = readText(root, `${source}/${backup}`);
    if (saved !== null && saved !== config) throw new LiteError("CONFLICT", `备份冲突：${backup}`);
    changes.set(`${target}/${backup}`, config);
    changes.set(".pinni/config.yaml", stringify({ ...old, schemaVersion: 1, product: "pinni", contextBudget: old.contextBudget ?? 16384, autoCommit: "off" }));
  }
  return changes;
}

function convertTasks(root: string, source: LegacyDirectory, changes: Map<string, string | null>, dir = "tasks"): void {
  for (const entry of entries(root, `${source}/${dir}`)) {
    if (!entry.isDirectory()) continue;
    const folder = `${dir}/${entry.name}`;
    const read = (name: string): string | null => readText(root, `${source}/${folder}/${name}`);
    const quick = read("task.md");
    const standard = read("task.json");
    if (quick !== null) {
      const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalize(quick));
      if (standard !== null || !match || metadata(parse(match[1])).id !== safeName(entry.name) || !/\n<!-- (?:pinni|tll):plan -->\n/.test(match[2])) {
        throw new Error(`任务格式冲突：${folder}`);
      }
      continue;
    }
    if (standard === null) {
      convertTasks(root, source, changes, folder);
      continue;
    }
    const id = safeName(entry.name);
    const raw = object(JSON.parse(standard));
    const plan = read("plan.md");
    const implement = read("implement.md");
    if (plan !== null && implement !== null && normalize(plan) !== normalize(implement)) throw new Error(`${folder}：plan.md 与 implement.md 冲突`);
    if (raw.schemaVersion !== undefined) {
      if (metadata(raw).id !== id) throw new Error(`任务 ID 冲突：${folder}`);
      continue;
    }
    const statuses: Record<string, string> = { planning: "draft", in_progress: "doing", "in-progress": "doing", doing: "doing",
      review: "doing", completed: "done", done: "done", archived: "done", blocked: "blocked", cancelled: "cancelled" };
    const creator = [raw.creator, "legacy-unknown"].find(Boolean);
    const data = metadata({
      ...raw, schemaVersion: 1, id, title: [raw.title, raw.name, id].find(Boolean), creator,
      owner: [raw.owner, raw.assignee, creator].find(Boolean), status: statuses[String(raw.status)] ?? "draft",
      createdAt: [raw.createdAt, raw.created_at, "unknown"].find(Boolean),
      updatedAt: [raw.updatedAt, raw.updated_at, "unknown"].find(Boolean), legacy: raw,
    });
    changes.set(`${target}/${folder}/task.json`, json(data));
    if (read("prd.md") === null) changes.set(`${target}/${folder}/prd.md`, "");
    if (plan === null) changes.set(`${target}/${folder}/plan.md`, implement ?? "");
  }
}

// 先隔离旧事务和授权；目标目录一旦可见，就已有可恢复的内容事务。
export function migrationMoves(root: string, source: LegacyDirectory | null): DirectoryMove[] {
  if (!source) return [];
  const moves: DirectoryMove[] = [];
  for (const name of ["transactions", "policies"]) {
    const from = `${source}/.local/${name}`;
    const to = `${source}/.local/pre-pinni-${name}`;
    if (fs.existsSync(filePath(root, to))) throw new LiteError("CONFLICT", `备份冲突：${to}`);
    if (fs.existsSync(filePath(root, from))) moves.push({ from, to });
  }
  return [...moves, { from: source, to: target }];
}

export function applyMigration(root: string, source: LegacyDirectory | null, recheck: () => { changes: Change[]; moves: DirectoryMove[] }): Transaction {
  let owner: string = source ?? target;
  return withFileLock(root, () => `${owner}/${lock}`, () => {
    const { changes, moves } = recheck();
    if (!source) return transact(root, changes);
    const id = randomUUID();
    const key = `${source}/${journal}`;
    writeAtomic(root, key, json({ schemaVersion: 1, moves, transaction: id }));
    let tx: Transaction;
    try {
      for (const { from, to } of moves.slice(0, -1)) {
        if (fs.existsSync(filePath(root, to))) throw new Error(`目标已存在：${to}`);
        fs.renameSync(filePath(root, from), filePath(root, to));
      }
      tx = stageTransaction(root, changes, source, id);
      if (fs.existsSync(filePath(root, target))) throw new Error("目标已存在：.pinni");
      fs.renameSync(filePath(root, source), filePath(root, target));
      owner = target;
    } catch (error) {
      throw new LiteError("MIGRATION_PENDING", `目录迁移中断，请按 ${key} 核对并还原已移动的目录：${String(error)}`);
    }
    return completeTransaction(root, tx);
  });
}
