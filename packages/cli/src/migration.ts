import fs from "node:fs";
import { applyMigration, canonicalJson, checkWriteParents, hash, legacyChanges, legacyFiles, LiteError, migrationMoves, normalize, object, projectSource, readConfig, readText, relativeKey, requiredText, type Change, type JsonObject } from "@pinni/core";
import { detachRules, detachTools, legacyRules, legacyTools, type Reader } from "./legacy.js";
import { MIGRATION_GUIDE, readProposal, type Proposal } from "./proposal.js";
import { defaultUser, writable, type Runtime } from "./runtime.js";
import { install, planInstall, readManifest, type InstallOptions } from "./templates.js";

interface InitOptions extends InstallOptions {
  proposal?: string;
  apply?: boolean;
  expect?: string;
}

interface Project {
  source: ReturnType<typeof projectSource>;
  rules: ReturnType<typeof legacyRules>;
  tools: string[];
  review: boolean;
}

function inspect(root: string, locked: boolean): Project {
  // 现有项目先报告损坏的模板清单，即使本地同时存在待恢复的事务。
  readManifest((key) => readText(root, key));
  const source = projectSource(root, locked);
  if (!source) readConfig(root);
  const rules = legacyRules(root);
  const tools = legacyTools(root);
  const review = source !== null || tools.length > 0 || rules.some((item) => item.block !== undefined || item.directives.length > 0);
  return { source, rules, tools, review };
}

interface Review extends JsonObject {
  source: Project["source"];
  moves: ReturnType<typeof migrationMoves>;
  changes: Change[];
  revision: string;
  blockers: string[];
  warnings: string[];
  user?: string;
}

function legacyTemplates(before: Reader, changes: Map<string, string | null>): JsonObject {
  if (before(".pinni/.pinni-templates.json") !== null) throw new LiteError("CONFLICT", "旧目录中已有 .pinni-templates.json，请先检查目标模板清单冲突");
  const key = ".pinni/.lite-templates.json";
  const old = before(key);
  if (old === null) return {};
  const manifest = object(JSON.parse(old));
  if (manifest.hashes !== undefined) object(manifest.hashes);
  if (manifest.platforms !== undefined && (!Array.isArray(manifest.platforms) || !manifest.platforms.every((id) => typeof id === "string"))) {
    throw new LiteError("INVALID_MANIFEST", "旧模板清单 platforms 必须为字符串数组");
  }
  if (manifest.rootGitignore !== undefined && typeof manifest.rootGitignore !== "boolean") throw new LiteError("INVALID_MANIFEST", "旧模板清单 rootGitignore 必须为布尔值");
  const backup = ".pinni/history/lite-templates.json";
  const saved = before(backup);
  if (saved !== null && saved !== old) throw new LiteError("CONFLICT", "备份冲突：" + backup);
  changes.set(backup, old);
  changes.set(key, null);
  return manifest;
}

function planEdits(root: string, original: Map<string, string | null>, options: InstallOptions, before: Reader, proposal?: Proposal): { changes: Change[]; warnings: string[] } {
  const desired = new Map(original);
  if (proposal) {
    desired.set("AGENTS.md", proposal.agents);
    if (proposal.project !== undefined) desired.set(".pinni/project.md", proposal.project);
    for (const [key, value] of Object.entries(proposal.specs)) desired.set(key, value);
  }
  const templates = planInstall(root, options, (key) => desired.has(key) ? desired.get(key) ?? null : before(key));
  if (templates.conflicts.length) throw new LiteError("TEMPLATE_CONFLICT", templates.conflicts.join("\n"));
  for (const item of templates.changes) desired.set(item.path, item.after);
  const backups: Change[] = [];
  const edits: Change[] = [];
  for (const [path, after] of desired) {
    const text = before(path);
    if (text === after) continue;
    if (text !== null && (!path.startsWith(".pinni/") || path === ".pinni/project.md" || path.startsWith(".pinni/spec/"))) {
      const backup = ".pinni/.local/backups/init/" + path;
      const saved = before(backup);
      if (saved !== null && saved !== text) throw new LiteError("CONFLICT", "备份冲突：" + backup);
      if (saved === null) backups.push({ path: backup, before: null, after: text });
    }
    edits.push({ path, before: text, after });
  }
  const changes = [...backups, ...edits];
  const paths = new Set<string>();
  for (const edit of changes) {
    const key = relativeKey(edit.path).toLowerCase();
    if (paths.has(key)) throw new LiteError("CONFLICT", "迁移目标路径冲突：" + edit.path);
    paths.add(key);
  }
  for (const key of paths) {
    const segments = key.split("/");
    while (segments.length > 1) {
      segments.pop();
      if (paths.has(segments.join("/"))) throw new LiteError("CONFLICT", "迁移目标父路径冲突：" + key);
    }
  }
  return { changes, warnings: templates.warnings };
}

function stale(): never {
  throw new LiteError("REVISION_CONFLICT", "迁移来源、选项或整理方案已变化，请重新运行 pinni init 预览并确认。");
}

function previewRevision(value: unknown): string {
  return hash(JSON.stringify(JSON.parse(canonicalJson(value)), (_key, item) => typeof item === "string" ? normalize(item) : item));
}

function initCommand(options: InitOptions): string {
  // 终端提示面向 PowerShell 或 POSIX Shell，不把项目数据当作命令执行。
  const quote = (value: string): string => "'" + value.replaceAll("'", process.platform === "win32" ? "''" : "'\\''") + "'";
  const args = ["pinni init"];
  if (options.user !== undefined) args.push("-u", quote(options.user));
  if (options.platforms) args.push("--platforms", quote(options.platforms.join(",")));
  if (options.hooks) args.push("--hooks");
  if (options.rootGitignore !== undefined) args.push(options.rootGitignore ? "--root-gitignore" : "--no-root-gitignore");
  return args.join(" ");
}

function preview(root: string, project: Project, options: InitOptions, register: boolean, proposal?: Proposal): Review {
  const { source, rules, tools } = project;
  const files = source ? legacyFiles(root, source) : legacyFiles(root, ".pinni/spec");
  const inputs = new Map<string, string | null>();
  const before: Reader = (path) => {
    const key = source ? path.replace(/^\.pinni\//, source + "/") : path;
    if (!inputs.has(key)) {
      checkWriteParents(root, key);
      inputs.set(key, readText(root, key));
    }
    return inputs.get(key) ?? null;
  };
  const changes = source ? legacyChanges(root, source) : new Map<string, string | null>();
  const manifest = source ? legacyTemplates(before, changes) : {};
  const ownership = source ? object(JSON.parse(before(".pinni/.template-hashes.json") ?? "{}")) : {};
  const legacyHashes = object(ownership.hashes ?? ownership);
  const review = detachRules(rules, before, changes, object(manifest.hashes ?? {}), legacyHashes);
  detachTools(root, source, before, changes, legacyHashes);
  const platforms = new Set((manifest.platforms ?? []) as string[]);
  if (changes.has("CLAUDE.md")) platforms.add("claude");
  if (changes.has(".cursor/rules/tll.mdc") || changes.has(".cursor/rules/trellis-lite.mdc")) platforms.add("cursor");
  let user = options.user;
  if (user !== undefined) user = requiredText(user, "--user").trim();
  else if (register) {
    try { user = defaultUser(root, source ?? undefined); }
    catch (error) {
      if (!(error instanceof LiteError) || error.code !== "USER_REQUIRED") throw error;
    }
  }
  const settings = {
    user, platforms: [...platforms, ...(options.platforms ?? [])], hooks: options.hooks,
    rootGitignore: options.rootGitignore ?? (manifest.rootGitignore as boolean | undefined),
  };
  const moves = migrationMoves(root, source);
  const base = planEdits(root, changes, settings, before);
  // 版本覆盖所有决策输入，包括不改写的旧 PRD、工作流及现有专题；锁和输出格式不参与。
  const baseRevision = previewRevision({
    root: fs.realpathSync(root), source, moves, files, inputs: Object.fromEntries(inputs),
    platforms: options.platforms, rootGitignore: options.rootGitignore, user: options.user, settings, changes: base.changes,
  });
  if (proposal && proposal.baseRevision !== baseRevision) stale();
  const final = proposal ? planEdits(root, changes, settings, before, proposal) : base;
  const revision = proposal ? previewRevision({ proposal, changes: final.changes }) : baseRevision;
  const blockers = proposal ? [] : [...review];
  if (register && !user) blockers.push("未登记用户且缺少 Git user.name，请加 -u <姓名> 重新预览。");
  const command = initCommand(options);
  const apply = command + (proposal ? " --proposal -" : "") + " --apply --expect " + revision;
  return {
    status: "INIT_REVIEW_REQUIRED", applied: false, source, projectType: source?.slice(1) ?? "rules",
    evidence: { directory: source, tools, blocks: rules.flatMap((rule) => rule.block ?? []), directives: rules.flatMap((rule) => rule.directives) },
    files: Object.keys(files), moves, ...final, user, baseRevision, revision, proposalRequired: review.length > 0, canApply: blockers.length === 0,
    blockers, decisions: proposal?.decisions ?? [], questions: proposal?.questions ?? [],
    automatic: (source ? "移动目录，转换旧任务与配置，隔离旧授权。" : "") + "备份受影响的规则与知识，清理已核验的旧模板和注册项，生成 Pinni 区块。",
    agentInstructions: MIGRATION_GUIDE.replace("pinni init --dry-run", () => command + " --dry-run"),
    next: blockers.length ? "请解决阻塞项并重新预览。"
      : !register ? "停止旧工具写入，确认差异后使用原迁移脚本加 --apply 执行。"
      : "停止旧工具写入，确认以上差异后在项目根目录执行" + (proposal ? "（标准输入传入同一方案）" : "") + "：\n" + apply,
  };
}

function migrate(root: string, project: Project, options: InitOptions, register: boolean): JsonObject {
  const proposal = options.proposal !== undefined ? readProposal(options.proposal) : undefined;
  const plan = preview(root, project, options, register, proposal);
  if (!options.apply) return plan;
  if (plan.blockers.length) throw new LiteError("INIT_REVIEW_REQUIRED", plan.blockers.join("\n"));
  const expect = register ? options.expect : plan.revision;
  if (plan.revision !== expect) stale();
  const transaction = applyMigration(root, project.source, () => {
    const current = inspect(root, true);
    if (current.source !== project.source || !current.review) stale();
    const checked = options.proposal && options.proposal !== "-" ? readProposal(options.proposal) : proposal;
    const locked = preview(root, current, options, register, checked);
    if (locked.revision !== expect || locked.blockers.length) stale();
    return locked;
  });
  for (const change of transaction.changes) {
    if (readText(root, change.path) !== change.after) throw new LiteError("CONFLICT", "迁移后文件发生变化，请核对：" + change.path);
  }
  if (!readConfig(root)) throw new LiteError("INVALID_CONFIG", "迁移后找不到 .pinni/config.yaml，请检查迁移记录。");
  return {
    applied: true, moves: plan.moves, changed: transaction.changes.map((item) => item.path),
    transaction: transaction.id, user: plan.user, warnings: plan.warnings,
  };
}

export function initialize(env: Runtime, name: string, options: InitOptions): JsonObject {
  if (options.apply) {
    writable(env);
    if (!options.expect || options.dryRun) throw new LiteError("INVALID_DATA", "--apply 需要 --expect <预览版本>，不能与 --dry-run 同用");
  } else if (options.expect !== undefined) throw new LiteError("INVALID_DATA", "--expect 仅用于 --apply");
  const project = inspect(env.root, false);
  if (project.review) {
    if (name !== "init") throw new LiteError("INIT_REVIEW_REQUIRED", "检测到旧项目或旧指令，请运行 pinni init 预览迁移。");
    return migrate(env.root, project, options, true);
  }
  if (options.apply || options.proposal !== undefined) stale();
  if (!options.dryRun) writable(env);
  const user = name === "init" ? requiredText(options.user ?? defaultUser(env.root), "--user").trim() : undefined;
  return install(env.root, { ...options, user });
}

/** 兼容仓库脚本：仅迁移旧目录；默认不登记用户，--apply 沿用一次性确认。 */
export function migrateDirectory(root: string, apply: boolean, user?: string): JsonObject {
  if (apply && process.env.PINNI_READ_ONLY === "1") throw new LiteError("READ_ONLY", "只读模式禁止迁移");
  const project = inspect(root, false);
  if (!project.source) throw new LiteError("CONFLICT", "需要且只能存在一个 .tll 或 .trellis，目标 .pinni 不得已存在");
  return migrate(root, project, { apply, user }, false);
}
