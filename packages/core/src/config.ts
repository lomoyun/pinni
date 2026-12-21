import { parse } from "yaml";
import { readText } from "./files.js";
import { LiteError, object, type JsonObject } from "./model.js";

export function readConfig(root: string): JsonObject | null {
  const text = readText(root, ".pinni/config.yaml");
  if (text === null) return null;
  const config = object(parse(text));
  if (config.product !== "pinni") {
    throw new LiteError("INVALID_CONFIG", "配置 product 必须为 pinni。先核对 .pinni 的来源和迁移记录。旧 .tll 或 .trellis 项目在原目录名下运行 pinni init 预览迁移。");
  }
  return config;
}

export function contextBudget(root: string, fallback: number): number {
  const config = readConfig(root);
  if (!config) return fallback;
  const budget = config.contextBudget ?? fallback;
  if (!Number.isSafeInteger(budget) || Number(budget) < 1024) throw new LiteError("INVALID_CONFIG", "contextBudget must be an integer >= 1024");
  return Number(budget);
}
