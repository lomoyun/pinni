import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { filePath, json, readText, relativeKey, safeName, withFileLock, writeAtomic } from "./files.js";
import { LiteError, object } from "./model.js";

export interface Change {
  path: string;
  before: string | null;
  after: string | null;
}
export interface Transaction {
  schemaVersion: 1;
  id: string;
  state: "pending" | "applied" | "rolled-back";
  changes: Change[];
}

export function changesFor(root: string, desired: Record<string, string | null>): Change[] {
  return Object.entries(desired).map(([key, after]) => ({ path: relativeKey(key), before: readText(root, key), after }))
    .filter((change) => change.before !== change.after);
}

function validateChanges(root: string, changes: Change[], retry: boolean): void {
  const seen = new Set<string>();
  for (const change of changes) {
    const key = relativeKey(change.path).toLowerCase();
    if (seen.has(key)) throw new LiteError("CONFLICT", `Duplicate transaction path: ${key}`);
    seen.add(key);
    const actual = readText(root, change.path);
    if (actual !== change.before && (!retry || actual !== change.after)) throw new LiteError("CONFLICT", `Changed since planning: ${change.path}`);
  }
}

function applyChanges(root: string, changes: Change[]): void {
  for (const change of changes) {
    const actual = readText(root, change.path);
    if (actual === change.after) continue;
    if (actual !== change.before) throw new LiteError("CONFLICT", `Changed during transaction: ${change.path}`);
    if (change.after === null) fs.unlinkSync(filePath(root, change.path));
    else writeAtomic(root, change.path, change.after);
  }
}

/** 调用方持有业务锁；完整 before/after 日志先落盘，恢复不覆盖后续编辑。 */
export function transact(root: string, changes: Change[]): Transaction {
  validateChanges(root, changes, false);
  const tx = stageTransaction(root, changes);
  return completeTransaction(root, tx);
}

/** @internal 迁移时先把目标路径的日志存入即将改名的源目录。 */
export function stageTransaction(root: string, changes: Change[], directory = ".pinni", id = randomUUID()): Transaction {
  const tx: Transaction = { schemaVersion: 1, id, state: "pending", changes };
  writeAtomic(root, `${directory}/.local/transactions/${id}.json`, json(tx));
  return tx;
}

/** @internal 调用方持有写锁。 */
export function completeTransaction(root: string, tx: Transaction): Transaction {
  try {
    applyChanges(root, tx.changes);
    tx.state = "applied";
    writeAtomic(root, `.pinni/.local/transactions/${tx.id}.json`, json(tx));
  } catch (error) {
    throw new LiteError("TRANSACTION_PENDING", `请核对后执行 pinni recover ${tx.id}：${String(error)}`, { transaction: tx.id });
  }
  return tx;
}

export function readTransaction(root: string, id: string): Transaction {
  const data = object(JSON.parse(readText(root, `.pinni/.local/transactions/${safeName(id)}.json`) ?? "null"));
  if (data.schemaVersion !== 1 || data.id !== id || !Array.isArray(data.changes)) throw new LiteError("INVALID_DATA", "Invalid transaction");
  if (!["pending", "applied", "rolled-back"].includes(String(data.state))) throw new LiteError("INVALID_DATA", "Invalid transaction state");
  for (const value of data.changes) {
    const change = object(value);
    if (typeof change.path !== "string" || ![change.before, change.after].every((item) => item === null || typeof item === "string")) throw new LiteError("INVALID_DATA", "Invalid transaction change");
    relativeKey(change.path);
  }
  return data as unknown as Transaction;
}

export function recover(root: string, id: string, rollback = false): Transaction {
  return withFileLock(root, () => ".pinni/.local/locks/project.lock", () => {
    const tx = readTransaction(root, id);
    if (tx.state === "rolled-back") return tx;
    const changes = rollback ? tx.changes.map((item) => ({ ...item, before: item.after, after: item.before })) : tx.changes;
    validateChanges(root, changes, true);
    applyChanges(root, changes);
    tx.state = rollback ? "rolled-back" : "applied";
    writeAtomic(root, `.pinni/.local/transactions/${tx.id}.json`, json(tx));
    return tx;
  });
}
