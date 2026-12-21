import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readTask, readText, readTrace, writeAtomic } from "@pinni/core";
import { git } from "../src/git.js";
import { ENTRY, HOOK_PLATFORMS } from "../src/platforms.js";

const bin = fileURLToPath(new URL("../bin/pinni.js", import.meta.url));
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-cli-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.name", "Alice"]);
  git(root, ["config", "user.email", "alice@example.test"]);
});
afterEach(async () => { await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function run(args: string[], input?: unknown): { status: number | null; data: Record<string, unknown>; output: string } {
  const result = spawnSync(process.execPath, [bin, "--root", root, ...args], { input: input === undefined ? undefined : JSON.stringify(input), encoding: "utf8", windowsHide: true });
  return { status: result.status, data: result.stdout && !args.includes("--text") ? JSON.parse(result.stdout) : {}, output: result.stdout + result.stderr };
}

function files(directory = root, includeLocal = false): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || (!includeLocal && entry.name === ".local")) return [];
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? files(full, includeLocal) : [path.relative(root, full).replace(/\\/g, "/")];
  });
}

it("installs six shared files and updates idempotently", () => {
  expect(run(["init"]).status).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain(ENTRY);
  expect(files().length).toBe(6);
  expect(files().reduce((sum, key) => sum + Buffer.byteLength(readText(root, key) ?? ""), 0)).toBeLessThanOrEqual(30 * 1024);
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  expect(run(["update"]).data.changed).toEqual([]);
});

it("warns about missing PRD-referenced specs on task writes without blocking, and no longer accepts binding flags", () => {
  writeAtomic(root, ".pinni/spec/compat.md", "COMPAT_BODY");
  const prdFile = path.join(root, "prd.md");
  writeAtomic(root, "prd.md", "## 参考资料\n- 规则：.pinni/spec/compat.md\n- 规则: .pinni/spec/lost.md\n");
  const draft = run(["task", "new", "Rules", "--standard", "--id", "rules", "--prd", prdFile]);
  expect(draft.status).toBe(0);
  expect(draft.data.warnings).toEqual(["PRD 点名的规范不存在：.pinni/spec/lost.md"]);
  expect(draft.data.meta).not.toHaveProperty("specs");
  const quiet = run(["task", "new", "Quiet", "--id", "quiet", "--start", "--brief", "规则：.pinni/spec/compat.md"]);
  expect(quiet.status).toBe(0);
  expect(quiet.data).not.toHaveProperty("warnings");
  const loud = run(["task", "new", "Loud", "--id", "loud", "--start", "--brief", "规则：.pinni/spec/gone.md", "--text"]);
  expect(loud.status).toBe(0);
  expect(loud.output).toContain("提示：PRD 点名的规范不存在：.pinni/spec/gone.md");
  writeAtomic(root, "prd.md", "## 参考资料\n- 规则：.pinni/spec/compat.md\n");
  const fixed = run(["task", "update", "rules", "--expect", String(draft.data.revision), "--prd", prdFile]);
  expect(fixed.status).toBe(0);
  expect(fixed.data).not.toHaveProperty("warnings");
  expect(run(["context", "rules"]).output).toContain("COMPAT_BODY");
  writeAtomic(root, "prd.md", "本次不再使用 .pinni/spec/compat.md 中的旧规则。\n- .pinni/spec/lost.md");
  const old = run(["task", "update", "rules", "--expect", String(fixed.data.revision), "--prd", prdFile]);
  expect(old.data.warnings).toEqual([expect.stringMatching(/规则：.*context --spec/)]);
  expect(run(["context", "rules"]).output).not.toContain("COMPAT_BODY");
  expect(run(["context", "rules", "--spec", ".pinni/spec/compat.md"]).output).toContain("COMPAT_BODY");
  for (const args of [["task", "new", "X", "--spec", ".pinni/spec/compat.md"], ["task", "update", "rules", "--expect", "x", "--clear-specs"]]) {
    expect(run(args).data).toHaveProperty("error.code", "COMMAND_FAILED");
  }
}, 30_000);

it("passes PRD-referenced knowledge to a fresh reader without leaking attempts, advice or checks into review", () => {
  const spec = ".pinni/spec/rules.md";
  writeAtomic(root, spec, "COMPATIBILITY_RULE");
  const created = run(["task", "new", "Relay", "--start", "--id", "relay", "--brief", `验收：保留零值\n规则：${spec}`]);
  expect(created.data).not.toHaveProperty("warnings");
  const args = ["relay", "--expect", String((created.data.task as { revision: string }).revision)];
  const proof = run(["checkpoint", ...args, "--summary", "PRIVATE_REPORT", "--tried", "PRIVATE_FIRST", "--tried", "PRIVATE_SECOND",
    "--check", "PRIVATE_OK", "--changed", "src/a.ts"]);
  expect(proof.data).toHaveProperty("event.evidence.tried", ["PRIVATE_FIRST", "PRIVATE_SECOND"]);
  expect(run(["checkpoint", "relay", "--tried", "conflict", "--input", "unused"]).data).toHaveProperty("error.code", "CONFLICT");
  const handoff = run(["handoff", ...args, "--summary", "PRIVATE_HANDOFF", "--tried", "PRIVATE_BATCH", "--next", "PRIVATE_ADVICE", "--text"]);
  const note = files().find((file) => file.startsWith(".pinni/workspace/") && file.endsWith(".md"));
  for (const text of [handoff.output, readText(root, String(note))]) {
    expect(text).toContain("已试方案与结果");
    expect(text).toContain("PRIVATE_BATCH");
    expect(text).toContain("前任建议下一步（非硬约束）");
  }
  const reader = run(["--read-only", "context", "relay", "--text"]);
  for (const value of ["COMPATIBILITY_RULE", "PRIVATE_BATCH", "前任建议下一步（非硬约束）：PRIVATE_ADVICE"]) expect(reader.output).toContain(value);
  const finish = run(["task", "finish", ...args, "--summary", "PRIVATE_DONE", "--tried", "PRIVATE_LAST", "--tried", "PRIVATE_SCOPE"]);
  expect(finish.data).toHaveProperty("event.evidence.tried", ["PRIVATE_LAST", "PRIVATE_SCOPE"]);
  const review = run(["context", "relay", "--view", "verify"]);
  expect(review.output).toContain("COMPATIBILITY_RULE");
  expect(review.output).toContain("保留零值");
  expect(review.output).toContain("src/a.ts");
  expect(review.output).not.toMatch(/PRIVATE_|tried|S1:|rawEvidence|reportedChecks|jsonl#2/);
  const full = run(["context", "relay", "--view", "full"]);
  expect(full.output).toContain("PRIVATE_LAST");
  expect(full.output).toContain("rawEvidence");
}, 30_000);

it("shows the stale reason, successor and recovery command without printing shifted text", () => {
  writeAtomic(root, "docs/old.md", "superseded_by: current.md\n# CLI");
  writeAtomic(root, "docs/current.md", "CURRENT_BODY");
  const found = run(["recall", "cli"]);
  const [{ ref }] = found.data.results as { ref: string }[];
  const valid = run(["read", ref, "--text"]);
  expect(valid.output).toContain("后继文档：docs/current.md");
  expect(valid.output).toContain("# CLI");
  expect(valid.output).not.toContain("CURRENT_BODY");
  writeAtomic(root, "docs/old.md", "superseded_by: current.md\nSHIFTED_TEXT");
  const stale = run(["read", ref, "--text"]);
  expect(stale.status).toBe(0);
  expect(stale.output).toContain("引用已过期（引用内容已修改）");
  expect(stale.output).toContain("后继文档：docs/current.md");
  expect(stale.output).toContain("pinni recall");
  expect(stale.output).not.toMatch(/SHIFTED_TEXT|CURRENT_BODY/);
  writeAtomic(root, "docs/old.md", "superseded_by: missing.md");
  expect(run(["read", ref, "--text"]).output).toMatch(/提示：.*docs\/missing.md/);
});

it("keeps INVALID_CONFIG and points legacy projects to init", () => {
  writeAtomic(root, ".pinni/config.yaml", "product: tll\n");
  const result = run(["update", "--dry-run"]);
  expect(result.status).toBe(1);
  expect(result.data).toMatchObject({
    schemaVersion: 1,
    error: { code: "INVALID_CONFIG", message: expect.stringContaining("pinni init") },
  });
});

it("preserves custom AGENTS and hook entries without installing subagents", () => {
  writeAtomic(root, "AGENTS.md", "# Team conventions\nNever discard user edits.\n");
  writeAtomic(root, ".claude/settings.json", JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo custom" }] }] }, theme: "dark" }));
  expect(run(["init", "--platforms", "claude,codex,cursor", "--hooks"]).status).toBe(0);
  expect(readText(root, "AGENTS.md")).toContain("Never discard user edits");
  expect(readText(root, ".claude/settings.json")).toContain("echo custom");
  expect(files().some((key) => key.includes("/agents/") || key.endsWith(".py"))).toBe(false);
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  for (const prefix of [".codex/", ".claude/", ".cursor/"]) expect(files().filter((file) => file.startsWith(prefix)).length).toBeLessThanOrEqual(4);
});

it("hooks are read-only and return host-specific context", () => {
  run(["init"]);
  const before = git(root, ["status", "--porcelain", "--untracked-files=all"]);
  const snapshot = () => Object.fromEntries(files(root, true).map((key) => [key, fs.readFileSync(path.join(root, key)).toString("base64")]));
  const state = snapshot();
  for (const platform of HOOK_PLATFORMS) {
    const result = run(["--platform", platform, "hook"], { session_id: "native-session", permission_mode: "plan" });
    expect(result.status).toBe(0);
    const hook = result.data.hookSpecificOutput as { additionalContext: string } | undefined;
    const content = platform === "cursor" ? result.data.additional_context : hook?.additionalContext;
    expect(String(content).startsWith(ENTRY)).toBe(true);
    expect(snapshot()).toEqual(state);
  }
  expect(git(root, ["status", "--porcelain", "--untracked-files=all"])).toBe(before);
});

it("blocks all mutations in plan/read-only mode", () => {
  const before = files();
  expect(run(["--read-only", "init"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(run(["--read-only", "task", "new", "Must not exist"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(run(["--read-only", "session", "new"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(files()).toEqual(before);
  expect(fs.existsSync(path.join(root, ".pinni"))).toBe(false);
});

it("uses the real ignore result and supports plain text and explicit opt-out", () => {
  expect(run(["init", "--no-root-gitignore"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(run(["status"]).data.localIgnored).toBe(true);
  writeAtomic(root, ".pinni/.gitignore", "# not ignored\n");
  expect(run(["status"]).data.localIgnored).toBe(false);
  expect(run(["update", "--no-root-gitignore"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(run(["update"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toBeNull();
  expect(run(["update", "--root-gitignore"]).status).toBe(0);
  expect(readText(root, ".gitignore")).toContain("PINNI:START");
  expect(run(["update", "--dry-run"]).data.changes).toEqual([]);
  const guide = run(["guide"]).data;
  expect(guide.topic).toBe("collaboration");
  expect(run(["guide", "collaboration", "--text"]).output.trim()).toBe(String(guide.content).trim());
  expect(run(["status", "--text"]).output).toContain("登记用户：Alice");
}, 30000);

it("isolates windows and rejects ambiguous, mixed or unauthorized checkpoint requests", () => {
  run(["init"]);
  const revision = String(run(["task", "new", "Task", "--id", "one"]).data.revision);
  const record = ["checkpoint", "one", "--expect", revision, "--summary", "One"];
  expect(run(record).data).toHaveProperty("error.code", "SESSION_REQUIRED");
  const start = ["task", "start", "one", "--expect"];
  const first = run([...start, revision]).data;
  expect(first.sessionSource).toBe("new");
  const current = String((first.task as { revision: string }).revision);
  record[3] = current;
  for (const flag of ["--session", "--native-session"]) {
    expect(run([...record, flag, ""]).data).toHaveProperty("error.code", "INVALID_DATA");
  }
  const sent = run([...record, "--type", "verify", "--check", "test OK", "--unverified", "host", "--changed", "src/a", "--blocker", "none", "--next", "review"]);
  expect(sent.data.autoResolved).toBe(true);
  expect(sent.data.sessionSource).toBe("task-bound");
  expect(sent.data).toHaveProperty("event.seq", 1);
  expect(sent.data).toHaveProperty("event.evidence", { checks: ["test OK"], unverified: ["host"], files: ["src/a"], blockers: ["none"], next: ["review"] });
  expect(run([...record, "--input", "no-such-file"]).data).toHaveProperty("error.code", "CONFLICT");
  for (const type of ["handoff", "done"]) expect(run([...record, "--type", type]).data).toHaveProperty("error.code", "INVALID_EVENT");
  expect(run([...start, "old"]).data).toHaveProperty("error.currentRevision", current);
  expect(run(["session", "list"]).data.sessions).toHaveLength(1);
  expect(run([...start, current]).status).toBe(0);
  expect(run(["session", "list"]).data.sessions).toHaveLength(2);
  const ambiguous = run(record).data;
  expect(ambiguous).toHaveProperty("error.code", "SESSION_AMBIGUOUS");
  expect(ambiguous).toHaveProperty("error.candidates", expect.arrayContaining([(first.session as { id: string }).id]));
}, 45000);

it("maps verify sessions into read-only hooks without leaking a plan at startup", () => {
  run(["init"]);
  writeAtomic(root, "plan.md", "PRIVATE_PLAN");
  writeAtomic(root, "prd.md", "## 验收\n必须保留验收条件\n\n## 完成情况\n- S1：PRIVATE_RESULT");
  const task = run(["task", "new", "Goal", "--prd", path.join(root, "prd.md"), "--plan", path.join(root, "plan.md"), "--id", "demo"]).data;
  const mapped = ["--platform", "codex", "--native-session", "original"];
  const local = run(["session", "new", "--view", "verify", ...mapped]).data;
  expect(local.view).toBe("verify");
  const started = run(["task", "start", "demo", "--expect", String(task.revision), ...mapped]);
  expect(started.data).toHaveProperty("session.id", local.id);
  expect(started.data.sessionSource).toBe("native");
  expect(started.data).not.toHaveProperty("session.actor.platform");
  expect(started.output).not.toMatch(/PRIVATE_/);
  expect(started.output).toContain("必须保留验收条件");
  const rev = String((started.data.task as { revision: string }).revision);
  const recorded = run(["checkpoint", "demo", ...mapped, "--expect", rev, "--summary", "PRIVATE_SUMMARY", "--check", "PRIVATE_PASS", "--changed", "source.ts"]);
  expect(recorded.data).toMatchObject({ autoResolved: false, sessionSource: "native" });
  const handed = run(["handoff", "--expect", rev, "--summary", "PRIVATE_HANDOFF", "--blocker", "PRIVATE_BLOCK", "--session", String(local.id), "demo"]);
  expect(handed.data.sessionSource).toBe("explicit");
  const hook = ["hook", "--platform", "codex"];
  const bound = run(hook, { session_id: "original" });
  expect(bound.status).toBe(0);
  expect(bound.output).toContain("独立核对");
  expect(bound.output).toContain("source.ts");
  expect(bound.output).not.toMatch(/PRIVATE_|reportedChecks|\.jsonl#2/);
  const fresh = run(hook, { session_id: "another" });
  expect(fresh.output).toContain("candidates");
  expect(fresh.output).not.toContain("PRIVATE_PLAN");
  expect(run(["context", "demo", "--session", String(local.id)]).output).not.toMatch(/PRIVATE_|reportedChecks/);
  expect(run(["context", "demo", "--view", "full", ...mapped]).output).toContain("PRIVATE_PLAN");
  const restart = run(["task", "start", "--view", "verify", "--expect", rev, "demo", "--text"]);
  expect(restart.status).toBe(0);
  expect(restart.output).toContain("必须保留验收条件");
  expect(restart.output).not.toMatch(/PRIVATE_/);
}, 30000);

it("creates, binds and finishes a multiline Quick brief in two calls with a small receipt and complete trace", () => {
  const brief = "## 目标\n修复 **分页**\n\n## 验收\n- 切换后回到第一页\n";
  const first = run(["task", "new", "修复分页异常", "--id", "pagination", "--start", "--brief", brief]);
  expect(first.status).toBe(0);
  expect(Buffer.byteLength(first.output)).toBeLessThanOrEqual(1024);
  expect(first.data).toMatchObject({
    schemaVersion: 1, sessionSource: "new", autoResolved: false, view: "execute",
    task: { meta: { id: "pagination", status: "doing", creator: "Alice" }, format: "quick", directory: ".pinni/tasks/pagination" },
    session: { id: expect.any(String), actor: { human: "Alice" }, task: "pagination" },
  });
  expect(first.output).not.toMatch(/"prd"|"plan"|"files"|"snapshots"|"trace"|"platform"|第一页|S1:/);
  const task = first.data.task as { revision: string };
  expect(readTask(root, "pagination")).toMatchObject({ revision: task.revision, prd: brief, plan: "- [ ] S1: 实现并验证\n" });
  const last = run(["task", "finish", "pagination", "--expect", task.revision, "--summary", "分页验证", "--check", "正文与默认计划核对通过", "--changed", "src/page.ts", "--text"]);
  expect(last.status).toBe(0);
  expect(last.output).toContain("已记录 pagination / done");
  expect(last.output).not.toMatch(/第一页|undefined/);
  const done = readTask(root, "pagination");
  expect(done.meta.status).toBe("done");
  expect(readTrace(root, "pagination")).toMatchObject([{
    type: "done", snapshots: done.files, evidence: { checks: ["正文与默认计划核对通过"], files: ["src/page.ts"] },
  }]);
  expect(files(root, true).some((file) => /\/(policies|attribution)\//.test(file))).toBe(false);
}, 20000);

it("uses file inputs in Standard mode, projects the selected view and rejects stale finish", () => {
  const prd = "验收：保留正文\n\n## 完成情况\n- PRIVATE_REPORT\n";
  const plan = "- [ ] S7：PRIVATE_PLAN\n";
  writeAtomic(root, "input.md", "\uFEFF" + prd);
  writeAtomic(root, "plan.md", plan);
  const mapped = ["--platform", "codex", "--native-session", "review"];
  const local = run(["session", "new", ...mapped, "--actor", "Reviewer", "--view", "verify"]).data;
  const first = run(["task", "new", "目标", "--standard", "--id", "docs", "--start", ...mapped,
    "--prd", path.join(root, "input.md"), "--plan", path.join(root, "plan.md")]);
  expect(first.data).toMatchObject({ session: { id: local.id }, sessionSource: "native", view: "verify", task: { format: "standard", meta: { creator: "Reviewer" } } });
  expect(first.output).not.toMatch(/PRIVATE_|正文|"platform"/);
  const task = readTask(root, "docs");
  expect(task).toMatchObject({ format: "standard", prd, plan });
  expect(first.data).toHaveProperty("task.revision", task.revision);
  const current = run(["task", "update", "docs", "--expect", task.revision, "--plan", path.join(root, "input.md")]).data;
  const finish = ["task", "finish", "docs", ...mapped, "--summary", "done", "--expect"];
  expect(run([...finish, task.revision]).data).toHaveProperty("error.code", "REVISION_CONFLICT");
  expect(readTrace(root, "docs")).toEqual([]);
  expect(run([...finish, String(current.revision)]).status).toBe(0);
}, 30000);

it("supports a draft brief, readable start receipts and full session identity without echoing documents", () => {
  const draft = run(["task", "new", "Draft", "--brief", "草稿正文"]).data;
  expect(draft).toMatchObject({ meta: { status: "draft" }, prd: "草稿正文", files: expect.any(Object), revision: expect.any(String) });
  expect(files(root, true).some((file) => file.includes("/sessions/"))).toBe(false);
  const text = run(["task", "new", "中文", "--start", "--brief", "正文不回传", "--text"]);
  expect(text.status).toBe(0);
  expect(text.output).toMatch(/进行中 {2}中文\n版本：.+\n会话：/);
  expect(text.output).not.toMatch(/undefined|正文不回传|S1:/);
  const local = run(["session", "new", "--view", "verify", "--platform", "codex"]).data;
  expect(local.view).toBe("verify");
  vi.stubEnv("PINNI_CONTEXT_VIEW", "full");
  try {
    const receipt = run(["task", "new", "Full", "--start", "--brief", "正文不回传", "--session", String(local.id)]);
    expect(receipt.data).toMatchObject({
      session: { actor: { platform: "codex" }, view: "verify" }, view: "full", sessionSource: "explicit",
    });
    expect(receipt.output).not.toMatch(/正文不回传|S1:/);
  } finally { vi.unstubAllEnvs(); }
}, 30000);

it("rejects ambiguous Quick input in drafts and starts but preserves the same examples in Standard", () => {
  const prd = "Example\r\n<!-- tll:plan -->\r\n验收：完整显示\r\n<!-- pinni:plan -->";
  writeAtomic(root, "example.md", prd);
  const file = ["--prd", path.join(root, "example.md")];
  const create = ["task", "new", "Example", "--id", "example", "--platform", "codex", "--native-session", "window"];
  const before = files(root, true);
  for (const input of [file, ["--brief", prd]]) {
    for (const mode of [[], ["--start"]]) {
      const result = run([...create, ...mode, ...input]);
      expect(result.data).toMatchObject({ error: { code: "INVALID_DATA", message: expect.stringContaining("--standard") } });
      expect(files(root, true)).toEqual(before);
    }
  }
  const standard = run([...create, "--standard", ...file]);
  expect(standard.data).toMatchObject({ format: "standard", prd });
  expect(readText(root, ".pinni/tasks/example/prd.md")).toBe(prd);
  expect(run(["context", "example", "--view", "verify"]).data.sections).toContainEqual(expect.objectContaining({ content: prd }));
}, 30000);

it("requires explicit expansion and its new revision before updating a Quick PRD with a boundary", () => {
  const prd = "Example\n<!-- pinni:plan -->\n验收：必须保留";
  writeAtomic(root, "example.md", prd);
  const draft = run(["task", "new", "Example", "--id", "example", "--brief", "Original"]).data;
  const update = ["task", "update", "example", "--prd", path.join(root, "example.md"), "--expect"];
  const before = files(root, true);
  expect(run([...update, String(draft.revision)]).data).toMatchObject({
    error: { code: "INVALID_DATA", message: expect.stringMatching(/task expand.*revision/) },
  });
  expect(files(root, true)).toEqual(before);
  expect(readTask(root, "example").revision).toBe(draft.revision);
  const expanded = run(["task", "expand", "example", "--expect", String(draft.revision)]).data;
  expect(run([...update, String(draft.revision)]).data).toHaveProperty("error.code", "REVISION_CONFLICT");
  expect(readTask(root, "example")).toMatchObject({ format: "standard", prd: "Original", revision: expanded.revision });
  expect(run([...update, String(expanded.revision)]).data).toMatchObject({ prd, plan: draft.plan });
  expect(readTask(root, "example").prd).toBe(prd);
}, 30000);

it("rejects conflicting, empty, read-only and duplicate starts without partial state", () => {
  run(["init"]);
  writeAtomic(root, "empty.md", " \n");
  const base = ["task", "new", "Invalid", "--start", "--id", "unique", "--native-session", "new-window"];
  const before = files(root, true);
  for (const extra of [[], ["--brief", " \n"], ["--prd", path.join(root, "empty.md")]]) {
    expect(run([...base, ...extra]).data).toHaveProperty("error.code", "INVALID_DATA");
  }
  expect(run([...base, "--brief", "A", "--prd", "missing.md"]).data).toHaveProperty("error.code", "CONFLICT");
  expect(run(["task", "new", "Draft", "--brief", " "]).data).toHaveProperty("error.code", "INVALID_DATA");
  expect(run([...base, "--brief", "A", "--read-only"]).data).toHaveProperty("error.code", "READ_ONLY");
  expect(files(root, true)).toEqual(before);
  const draft = run(["task", "new", "Original", "--id", "unique"]).data;
  const after = files(root, true);
  expect(run([...base, "--brief", "A"]).data).toHaveProperty("error.code", "CONFLICT");
  expect(files(root, true)).toEqual(after);
  expect(readTask(root, "unique").revision).toBe(draft.revision);
}, 30000);

it("does not inherit code ownership or change the Git policy when reusing a finished window", () => {
  run(["init"]);
  const old = run(["task", "new", "Old", "--id", "old"]).data;
  const started = run(["task", "start", "old", "--expect", String(old.revision), "--files", "old.ts"]).data;
  const auth = ["--session", (started.session as { id: string }).id];
  const start = ["task", "new", "Next", "--id", "next", ...auth, "--start", "--brief", "验收：不继承文件"];
  expect(run(start).data).toMatchObject({ error: { code: "SESSION_BUSY", taskId: "old" } });
  expect(run(["task", "finish", "old", "--expect", (started.task as { revision: string }).revision, "--summary", "done"]).status).toBe(0);
  expect(run([...auth, "policy", "grant", "--scope", "task", "--duration", "session", "--ack", "allow-local-commits"]).status).toBe(0);
  const policy = run(["policy", "show"]).data;
  const next = run(start).data;
  expect(next).toMatchObject({ session: { id: auth[1], task: "next" }, sessionSource: "explicit" });
  expect(run(["policy", "show"]).data).toEqual(policy);
  writeAtomic(root, "old.ts", "user file");
  const finish = run([...auth, "task", "finish", "next", "--expect", (next.task as { revision: string }).revision, "--summary", "done", "--files", "old.ts"]);
  expect(finish.data).toMatchObject({ git: { status: "skipped", reason: expect.stringContaining("ownership") } });
  expect(git(root, ["ls-files", "--", "old.ts"])).toBe("");
}, 30000);

it("runs task/new/start/import/checkpoint/handoff/finish from built CLI", () => {
  run(["init"]);
  const created = run(["task", "new", "可追溯", "--id", "demo"]);
  expect(created.status).toBe(0);
  expect(created.data.schemaVersion).toBe(1);
  expect(run(["--session", "missing-session", "context", "demo"]).status).toBe(0);
  const local = run(["--actor", "Alice", "--platform", "codex", "session", "new"]);
  const session = String(local.data.id);
  expect(run(["--session", session, "task", "start", "demo", "--expect", String(created.data.revision)]).status).toBe(0);
  const started = run(["task", "show", "demo"]);
  const plan = "# Confirmed native plan\n- [x] S1: 保留原生步骤\n- [ ] S2: Verify\n";
  writeAtomic(root, "confirmed.md", plan);
  expect(run(["task", "update", "demo", "--expect", String(started.data.revision), "--plan", path.join(root, "confirmed.md")]).status).toBe(0);
  const imported = run(["task", "show", "demo"]);
  expect(imported.data.plan).toBe(plan);
  const base = ["--session", session];
  for (const command of ["checkpoint", "handoff"]) {
    const result = run([...base, command, "demo", "--expect", String(imported.data.revision), "--summary", "Imported confirmed plan", "--key", command]);
    expect(result.status).toBe(0);
    expect(result.data).toHaveProperty("git.status", "off");
  }
  expect(run([...base, "task", "finish", "demo", "--expect", String(imported.data.revision), "--summary", "Complete", "--key", "finish"]).status).toBe(0);
  expect(run(["task", "show", "demo"]).data).toHaveProperty("meta.status", "done");
  expect(files().some((file) => file.startsWith(".pinni/workspace/") && file.endsWith(".md"))).toBe(true);
}, 30_000);

it("keeps status and session list readable without treating corrupt bindings as absent on writes", () => {
  expect(run(["status"]).data.initialized).toBe(false);
  run(["init", "--platforms", "codex"]);
  const task = run(["task", "new", "Example", "--id", "one"]).data;
  const start = run(["task", "start", "one", "--expect", String(task.revision)]).data;
  writeAtomic(root, ".pinni/spec/index.md", "# Rules");
  const local = ".pinni/.local";
  writeAtomic(root, `${local}/sessions/broken.json`, "{");
  writeAtomic(root, `${local}/transactions/unreadable.json`, "null");
  writeAtomic(root, `${local}/transactions/pending.json`, JSON.stringify({ schemaVersion: 1, id: "pending", state: "pending", changes: [] }));
  writeAtomic(root, ".pinni/.pinni-templates.json", "{");
  const revision = (start.task as { revision: string }).revision;
  expect(run(["checkpoint", "one", "--expect", revision, "--summary", "must fail"]).data).toHaveProperty("error.code", "INVALID_SESSION");
  expect(run(["update"]).data).toHaveProperty("error.code", "INVALID_MANIFEST");
  writeAtomic(root, `${local}/locks/project.lock`, "{}");
  const status = run(["status"]);
  expect(status.status).toBe(0);
  expect(status.data).toMatchObject({ initialized: true, hasSpecIndex: true, locks: ["project.lock"], pendingTransactions: ["pending"], templateUpdatesNeeded: null });
  expect(status.data.sessions).toHaveLength(1);
  for (const name of ["broken.json", "unreadable.json", ".pinni-templates.json"]) expect(String(status.data.warnings)).toContain(name);
  const listed = run(["session", "list"]).data;
  expect(listed.sessions).toEqual(status.data.sessions);
  expect(String(listed.warnings)).toContain("broken.json");
  expect(run(["status", "--text"]).output).toContain("未完成事务：pending");
}, 30_000);

it("accepts repeated single-value options before a trailing task id and keeps changed paths out of commits", () => {
  run(["init"]);
  const task = run(["task", "new", "Example", "--id", "one"]).data;
  const files = ["--files", "a.ts", "--files", "b.ts"];
  const start = run(["task", "start", "--expect", String(task.revision), ...files, "one"]).data;
  const revision = (start.task as { revision: string }).revision;
  const session = (start.session as { id: string }).id;
  const auth = ["--session", session];
  expect(run([...auth, "policy", "grant", "--scope", "task", "--duration", "session", "--ack", "allow-local-commits"]).status).toBe(0);
  for (const key of ["a.ts", "b.ts", "c.ts", "d.ts"]) writeAtomic(root, key, "export {};");
  const result = run([...auth, "checkpoint", "--expect", revision, "--summary", "checks",
    "--check", "first", "--check", "second", "--unverified", "u1", "--unverified", "u2",
    "--blocker", "b1", "--blocker", "b2", "--next", "n1", "--next", "n2",
    ...files, "--changed", "c.ts", "--changed", "d.ts", "one"]);
  expect(result.data).toHaveProperty("event.evidence", { checks: ["first", "second"], unverified: ["u1", "u2"], blockers: ["b1", "b2"], next: ["n1", "n2"], files: ["c.ts", "d.ts"] });
  expect(result.data).toHaveProperty("git.status", "committed");
  expect(git(root, ["ls-files", "--", "a.ts", "b.ts", "c.ts", "d.ts"])).toBe("a.ts\nb.ts");
  for (const n of [1, 2]) writeAtomic(root, `.pinni/spec/${n}.md`, `SPEC_${n}`);
  const context = run(["context", "--spec", ".pinni/spec/1.md", "--spec", ".pinni/spec/2.md", "one", "--text"]);
  for (const marker of ["SPEC_1", "SPEC_2", "阻塞：b1、b2", "前任建议下一步（非硬约束）：n1、n2"]) expect(context.output).toContain(marker);
}, 30_000);

it("shows live Git changes in blind review and supports cancel, archive and rebinding after archive", () => {
  run(["init"]);
  writeAtomic(root, "src/app.ts", "export const v = 1;\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "init"]);

  const started = run(["task", "new", "两步闭环", "--id", "fast", "--start", "--brief", "## 验收标准\n- 修改 src/app.ts\n"]);
  expect(started.status).toBe(0);
  const session = (started.data.session as { id: string }).id;
  const rev = String((started.data.task as { revision: string }).revision);
  writeAtomic(root, "src/app.ts", "export const v = 2;\nexport const extra = true;\n");
  writeAtomic(root, "src/unreported.ts", "export const hidden = 1;\n");
  expect(run(["task", "finish", "fast", "--expect", rev, "--summary", "done", "--changed", "src/app.ts"]).status).toBe(0);

  // 前任只报了 src/app.ts；现场 Git 摘要必须暴露漏报的未跟踪文件，并排除 .pinni/。
  const review = ["context", "fast", "--view", "verify"];
  expect(run(review).data).not.toHaveProperty("gitDiff");
  const verify = run([...review, "--base", "HEAD"]);
  expect(verify.data).toHaveProperty("gitDiff.changedFiles", [{ path: "src/app.ts", added: 2, deleted: 1 }]);
  expect(verify.data).toHaveProperty("gitDiff.untrackedFiles", ["src/unreported.ts"]);
  const verifyText = run([...review, "--base", "HEAD", "--text"]).output;
  expect(verifyText).toContain("CLI 现场 Git 实测");
  expect(verifyText).toContain("[未跟踪]  src/unreported.ts");
  expect(run([...review, "--base", "HEAD", "--no-git-diff"]).data).not.toHaveProperty("gitDiff");
  expect(run(["context", "fast", "--base", "HEAD"]).data).not.toHaveProperty("gitDiff");
  expect(run(["context", "fast", "--view", "verify", "--base", "no-such-ref"]).data.warnings).toEqual(expect.arrayContaining([expect.stringContaining("no-such-ref")]));

  const draft = run(["task", "new", "可取消任务", "--id", "drop"]).data;
  expect(run(["task", "cancel", "drop", "--expect", "stale"]).data).toHaveProperty("error.code", "REVISION_CONFLICT");
  const cancelled = run(["task", "cancel", "drop", "--expect", String(draft.revision), "--reason", "不再需要"]);
  expect(cancelled.data).toMatchObject({ meta: { status: "cancelled", cancelReason: "不再需要" } });
  expect(run(["task", "cancel", "drop", "--expect", String(cancelled.data.revision)]).data).toHaveProperty("error.code", "INVALID_STATUS");
  expect(run(["task", "archive", "fast"]).data).toMatchObject({ archived: true, id: "fast", to: ".pinni/tasks/archive/fast" });
  expect(run(["task", "archive", "drop", "--text"]).output).toContain("已归档 drop");
  expect(run(["task", "list"]).data.tasks).toEqual([]);
  expect(run(["task", "list", "--archive"]).data.tasks).toHaveLength(2);
  expect(run(["task", "show", "drop"]).data).toMatchObject({ meta: { cancelReason: "不再需要" } });
  const history = run(["task", "show", "fast"]).data;
  expect(history.directory).toBe(".pinni/tasks/archive/fast");
  expect(run(["context", "fast"]).output).toContain(`.pinni/tasks/archive/fast/trace/${session}.jsonl#1`);
  expect(run(review).output).toContain("src/app.ts");
  expect(run(["context", "fast", "--view", "full"]).output).toContain("rawEvidence");
  for (const args of [["task", "update"], ["task", "start"], ["checkpoint"]]) {
    const extra = args[0] === "checkpoint" ? ["--summary", "late"] : [];
    expect(run([...args, "fast", "--expect", String(history.revision), ...extra]).data).toHaveProperty("error.code", "TASK_ARCHIVED");
  }

  // 原会话仍绑定已归档的 fast：应确认它已结束后允许换绑，而不是报 INVALID_TASK。
  const next = run(["--session", session, "task", "new", "下一项", "--id", "next", "--start", "--brief", "验收：换绑成功"]);
  expect(next.data).toMatchObject({ session: { id: session, task: "next" }, sessionSource: "explicit" });
  const open = run(["task", "new", "未完成", "--id", "open"]).data;
  expect(run(["task", "archive", "open"]).data).toHaveProperty("error.code", "INVALID_STATUS");
  expect(readText(root, `.pinni/tasks/open/task.md`)).not.toBeNull();
  expect(open.revision).toBeTypeOf("string");
}, 45_000);
