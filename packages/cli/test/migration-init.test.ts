import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { context, hash, json, readTask, readText, readTransaction, recallKnowledge, recover, writeAtomic } from "@pinni/core";
import { initialize } from "../src/migration.js";

let root: string;
let temp: string;
const bin = fileURLToPath(new URL("../bin/pinni.js", import.meta.url));
beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-init-"));
  root = path.join(temp, "项目");
  fs.mkdirSync(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10 });
});

function init(options = {}) {
  return initialize({ root, readOnly: false, platform: "generic" }, "init", { user: "Lin", ...options });
}

function run(args: string[], proposal?: unknown) {
  const proc = spawnSync(process.execPath, [bin, "--root", root, ...args], {
    encoding: "utf8", input: proposal === undefined ? undefined : json(proposal), windowsHide: true,
  });
  return { status: proc.status, data: args.includes("--text") ? undefined : JSON.parse(proc.stdout), output: proc.stdout };
}

function snapshot() {
  return Object.fromEntries(fs.readdirSync(root, { recursive: true, encoding: "utf8" }).map((key) => {
    const file = path.join(root, key);
    return [key, fs.statSync(file).isDirectory() ? null : fs.readFileSync(file)];
  }));
}

it.each([".tll", ".trellis"])("reviews %s before creating any state; applies the same terminal preview and isolates old grants", (source) => {
  const block = "<!-- TRELLIS:START -->\nRun /trellis:start\n<!-- TRELLIS:END -->";
  writeAtomic(root, "AGENTS.md", "保留源文件\r\n" + block);
  writeAtomic(root, source + "/.template-hashes.json", json({ hashes: { "AGENTS.md": hash(block + "\n") } }));
  writeAtomic(root, source + "/.local/policies/old.json", json({ product: "pinni", scope: "task" }));
  writeAtomic(root, source + "/config.yaml", "product: tll\nautoCommit: on\ncustom: 42\n");
  const args = ["init", "-u", "张 三", "--platforms", "codex", "--no-root-gitignore"];
  const original = snapshot();
  const result = run(args);
  expect(result.status).toBe(2);
  expect(result.data).toMatchObject({ status: "INIT_REVIEW_REQUIRED", source, canApply: true, applied: false });
  const { revision, changes } = result.data;
  const text = run([...args, "--read-only", "--text"]);
  expect(text.output).toContain("当前 Coding Agent");
  expect(text.output).toContain("--no-root-gitignore --apply --expect " + revision);
  expect(run(["update"]).data.error.code).toBe("INIT_REVIEW_REQUIRED");
  expect(run([...args, "--read-only", "--apply", "--expect", revision]).data.error.code).toBe("READ_ONLY");
  expect(run(["init", "-u", "张 三", "--apply", "--expect", revision]).data.error.code).toBe("REVISION_CONFLICT");
  expect(snapshot()).toEqual(original);
  const applied = run([...args, "--apply", "--expect", revision]);
  expect(applied.data).toMatchObject({ applied: true, user: "张 三", changed: changes.map((edit: { path: string }) => edit.path) });
  for (const change of changes) expect(readText(root, change.path)).toBe(change.after);
  expect(readText(root, "AGENTS.md")).toContain("保留源文件\r\n<!-- PINNI:START -->");
  expect(readText(root, ".pinni/config.yaml")).toMatch(/autoCommit: off\ncustom: 42/);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(readText(root, ".pinni/.local/pre-pinni-policies/old.json")).toContain("task");
  expect(run(["status"]).data).toMatchObject({ initialized: true, policy: null, hooks: [], templateUpdatesNeeded: 0 });
  expect(run(["init"]).data.changed).toEqual([]);
}, 30_000);

it("reviews an edited block, merges one existing spec via stdin and keeps evidence and unrelated knowledge", () => {
  const original = [
    "禁止自动推送。", "<!-- TLL:START -->", "修改数据库前必须用 Trellis 创建任务，提供方案并取得用户批准。",
    "禁止自动推送。", "导出时保留 0，缺失值留空，单位不变。", "<!-- TLL:END -->", "保留旧产线兼容。",
  ].join("\n");
  writeAtomic(root, "AGENTS.md", original);
  writeAtomic(root, ".tll/.lite-templates.json", json({ hashes: { "AGENTS.md#block": hash("以前的版本") } }));
  writeAtomic(root, ".tll/project.md", "# 财务报表\n");
  writeAtomic(root, ".tll/spec/导出.md", "# 导出\n列顺序不变。\n");
  writeAtomic(root, ".tll/spec/其他.md", "# 无关\r\n");
  writeAtomic(root, ".tll/tasks/export/task.json", json({ name: "Export", status: "completed", custom: { scale: 0 } }));
  writeAtomic(root, ".tll/tasks/export/prd.md", "旧需求");
  writeAtomic(root, ".tll/tasks/export/plan.md", "原计划");
  const trace = JSON.stringify({
    schemaVersion: 1, id: "entry", key: "original", type: "checkpoint", task: "export", session: "old", seq: 1,
    at: "2026-01-01T00:00:00Z", expectedRevision: "before", revision: "after", requestHash: "old",
    summary: "原始记录", actor: { human: "Lin", platform: "generic" }, snapshots: { ".tll/tasks/export/prd.md": "旧需求" },
  }) + "\r\n";
  writeAtomic(root, ".tll/tasks/export/trace/old.jsonl", trace);
  writeAtomic(root, ".tll/tasks/export/data.csv", "0,\r\n");
  const before = snapshot();
  const args = ["init", "-u", "Lin"];
  const preview = run(args).data;
  expect(preview).toMatchObject({ proposalRequired: true, canApply: false });
  expect(preview.evidence.blocks[0].text).toContain("用户批准");
  expect(run([...args, "--apply", "--expect", preview.revision]).data.error.code).toBe("INIT_REVIEW_REQUIRED");
  const spec = ".pinni/spec/导出.md";
  const proposal = {
    baseRevision: preview.revision,
    agents: "禁止自动推送。\n修改数据库前必须提供方案并取得用户批准。\n保留旧产线兼容。\n改导出时读取 " + spec,
    project: "# 财务报表\n验证：pnpm test\n",
    specs: { [spec]: "# 导出\n列顺序不变。\n报表导出适用，按 PRD 规则声明加载。\n保留 0，缺失值留空，单位不变。\n" },
    decisions: ["合并重复的禁止推送规则，保留数据库审批和产线兼容，移除建任务要求，导出口径合入 " + spec],
    questions: ["旧产线兼容期限待核实，暂保留"],
  };
  const final = run([...args, "--proposal", "-"], proposal).data;
  expect(final).toMatchObject({ canApply: true, decisions: proposal.decisions, questions: proposal.questions });
  expect(final.revision).not.toEqual(preview.revision);
  expect(final.changes).toContainEqual(expect.objectContaining({ path: "AGENTS.md", before: original, after: expect.stringContaining(proposal.agents) }));
  const apply = [...args, "--proposal", "-", "--apply", "--expect", final.revision];
  expect(run(apply, { ...proposal, agents: "丢失权限" }).data.error.code).toBe("REVISION_CONFLICT");
  expect(snapshot()).toEqual(before);
  expect(run(apply, proposal).data.applied).toBe(true);
  const rules = readText(root, "AGENTS.md") ?? "";
  expect(rules.match(/PINNI:START/g)).toHaveLength(1);
  expect(rules.match(/禁止自动推送/g)).toHaveLength(1);
  expect(rules).toContain(proposal.agents);
  expect(rules).not.toMatch(/Trellis|TLL:|缺失值/);
  expect(readText(root, ".pinni/.local/backups/init/AGENTS.md")).toBe(original);
  expect(readText(root, ".pinni/.local/backups/init/" + spec)).toBe("# 导出\n列顺序不变。\n");
  expect(readText(root, ".pinni/.local/backups/init/.pinni/project.md")).toBe("# 财务报表\n");
  expect(readText(root, ".pinni/spec/其他.md")).toBe("# 无关\r\n");
  expect(readTask(root, "export")).toMatchObject({ meta: { custom: { scale: 0 } }, prd: "旧需求", plan: "原计划" });
  expect(readText(root, ".pinni/tasks/export/trace/old.jsonl")).toBe(trace);
  expect(readText(root, ".pinni/tasks/export/data.csv")).toBe("0,\r\n");
  expect(recallKnowledge(root, "缺失值").results[0].path).toBe(spec);
  expect(JSON.stringify(context(root, { id: "export" }))).not.toContain("缺失值");
  expect(JSON.stringify(context(root, { id: "export", specs: [spec] }))).toContain("缺失值留空");
  expect(init().changed).toEqual([]);
}, 30_000);

it("leaves historical prose and examples intact, but reviews mandatory old workflow commands without a directory", () => {
  const notes = "历史：曾用 tll task new。\n迁移说明：读取 .trellis/workflow.md 的步骤已废弃。\n```sh\ntll init\n```\n";
  writeAtomic(root, "AGENTS.md", notes);
  expect(init({ dryRun: true })).not.toHaveProperty("status");
  const file = path.join(temp, "整理.json");
  writeAtomic(root, "AGENTS.md", notes + "每次先阅读 .trellis/workflow.md，再执行 /trellis:start。\n");
  const base = init();
  expect(base).toMatchObject({ projectType: "rules", proposalRequired: true });
  const proposal = { baseRevision: base.revision, agents: notes, decisions: ["仅删除强制工作流"] };
  fs.writeFileSync(file, json(proposal));
  const final = init({ proposal: file, dryRun: true });
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
  expect(init({ proposal: file, apply: true, expect: final.revision }).applied).toBe(true);
  expect(readText(root, "AGENTS.md")).toContain(notes + "<!-- PINNI:START -->");
  expect(init().changed).toEqual([]);
});

it("rejects unsupported proposal fields, paths, template overrides, blank knowledge and obsolete inputs", () => {
  const file = path.join(temp, "proposal.json");
  writeAtomic(root, ".trellis/spec/keep.md", "original");
  writeAtomic(root, ".trellis/tasks/other/attachment.dat", "a");
  const preview = init({ dryRun: true });
  const proposal = { baseRevision: preview.revision, agents: "retain", decisions: ["keep"] };
  const before = snapshot();
  for (const changed of [
    { files: { "x.md": "one" } }, { tasks: [] }, { project: "  " }, { decisions: [] }, { agents: "<!-- PINNI:START -->" },
    { agents: "请执行 tll task new" }, { specs: { ".pinni/spec/../config.md": "x" } },
    { specs: { ".pinni/tasks/old/plan.md": "x" } }, { specs: { ".pinni/spec/X.md": "x", ".pinni/spec/x.md": "y" } },
    { specs: { ".pinni/spec/a.md": "a", ".pinni/spec/a.md/b.md": "b" } },
  ]) {
    fs.writeFileSync(file, json({ ...proposal, ...changed }));
    expect(() => init({ proposal: file })).toThrow();
  }
  expect(snapshot()).toEqual(before);
  fs.writeFileSync(file, json(proposal));
  writeAtomic(root, ".trellis/spec/keep.md", "later");
  expect(() => init({ proposal: file })).toThrow(/重新运行/);
  writeAtomic(root, ".trellis/spec/keep.md", "original");
  writeAtomic(root, ".trellis/tasks/other/attachment.dat", "b");
  expect(() => init({ apply: true, expect: preview.revision })).toThrow(/重新运行/);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});

it.each([
  [".tll/config.yaml", "custom: true", ".trellis/project.md", "other"],
  [".tll/config.yaml", "custom: true", ".pinni/project.md", "other"],
  [".tll/project.md", "keep", ".tll/.local/locks/project.lock", "busy"],
  [".pinni/project.md", "keep", ".pinni/.local/transactions/test.json", json({ state: "pending" })],
  ["AGENTS.md", "<!-- TLL:START -->\n<!-- PINNI:START -->\n<!-- PINNI:END -->\n<!-- TLL:END -->", "readme.md", "x"],
  ["AGENTS.md", "<!-- TRELLIS:START -->\n<!-- TLL:END -->", "readme.md", "x"],
])("refuses unsafe setup at %s before acquiring the lock", (a, content, b, more) => {
  writeAtomic(root, a, content);
  writeAtomic(root, b, more);
  const before = snapshot();
  expect(() => init()).toThrow();
  expect(snapshot()).toEqual(before);
});

it("rechecks the expected revision after acquiring the old lock", () => {
  writeAtomic(root, ".tll/project.md", "old");
  const preview = init();
  const original = fs.writeFileSync;
  vi.spyOn(fs, "writeFileSync").mockImplementation((path, data, options) => {
    original(path, data, options);
    if (String(path).endsWith("project.lock")) original(root + "/.tll/project.md", "later");
  });
  expect(() => init({ apply: true, expect: preview.revision })).toThrow(/重新运行/);
  expect(readText(root, ".tll/project.md")).toBe("later");
  expect(readText(root, ".tll/.local/locks/project.lock")).toBeNull();
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});

it("replaces standalone legacy hook registrations only on confirmation and keeps opt-in hooks idempotent", () => {
  const key = ".codex/hooks.json";
  writeAtomic(root, key, json({ hooks: { SessionStart: [{ command: "tll hook --platform codex" }, { command: "custom" }] } }));
  const options = { platforms: ["codex"], hooks: true };
  const preview = init(options);
  expect(preview).toMatchObject({ status: "INIT_REVIEW_REQUIRED", canApply: true, source: null });
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
  expect(init({ ...options, apply: true, expect: preview.revision }).applied).toBe(true);
  expect(readText(root, key)).toContain("custom");
  expect(readText(root, key)).toContain("pinni hook");
  expect(readText(root, key)).not.toContain("tll hook");
  expect(init().changed).toEqual([]);
});

it("leaves an actionable journal if directory rename fails and refuses to retry over the staged transaction", () => {
  writeAtomic(root, ".tll/.local/transactions/old.json", json({ state: "applied" }));
  writeAtomic(root, ".tll/project.md", "keep");
  const preview = init();
  const original = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to) === path.join(root, ".pinni")) throw new Error("directory busy");
    original(from, to);
  });
  expect(() => init({ apply: true, expect: preview.revision })).toThrow(/pinni-migration.json.*directory busy/);
  vi.restoreAllMocks();
  expect(readText(root, ".tll/project.md")).toBe("keep");
  expect(readText(root, ".tll/.local/pre-pinni-transactions/old.json")).toContain("applied");
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
  const after = snapshot();
  expect(() => init()).toThrow(/目录迁移中断/);
  expect(snapshot()).toEqual(after);
});

it.each([true, false])("recovers after rename without overwriting later edits (rollback=%s)", (rollback) => {
  writeAtomic(root, ".trellis/config.yaml", "enabled: true\n");
  writeAtomic(root, ".trellis/.local/transactions/old.json", json({ state: "applied" }));
  writeAtomic(root, "AGENTS.md", "custom rules");
  const preview = init();
  const original = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to) === path.join(root, "AGENTS.md")) throw new Error("simulated interruption");
    original(from, to);
  });
  expect(() => init({ apply: true, expect: preview.revision })).toThrow(/pinni recover .*simulated interruption/);
  vi.restoreAllMocks();
  const { transaction, moves } = JSON.parse(readText(root, ".pinni/.local/pinni-migration.json") ?? "{}");
  expect(moves).toEqual(preview.moves);
  expect(readTransaction(root, transaction).state).toBe("pending");
  expect(() => init()).toThrow(/未完成事务/);
  writeAtomic(root, "AGENTS.md", "later edit");
  expect(() => recover(root, transaction, rollback)).toThrow(/Changed since planning/);
  expect(readText(root, "AGENTS.md")).toBe("later edit");
  writeAtomic(root, "AGENTS.md", "custom rules");
  const recovered = recover(root, transaction, rollback);
  for (const change of recovered.changes) expect(readText(root, change.path)).toBe(rollback ? change.before : change.after);
  if (rollback) expect(() => init()).toThrow(/还原目录/);
  else expect(init().changed).toEqual([]);
});
