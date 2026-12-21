import fs from "node:fs";
import { Command } from "commander";
import { createSession, entries, LiteError, listSessions, listTasks, nativeAdvice, readConfig, readLocalUser, readText, readTransaction, recover, requiredText, type JsonObject } from "@pinni/core";
import { grantPolicy, readPolicy, revokePolicy } from "./policy.js";
import { actor, inputFile, runtime, wrap, writable } from "./runtime.js";
import { git } from "./git.js";
import { COLLABORATION_GUIDE, hookOutput, platformReport } from "./platforms.js";
import { planInstall, readManifest } from "./templates.js";
import { initialize } from "./migration.js";

export function adminCommands(program: Command): void {
  for (const name of ["init", "update"]) {
    const command = program.command(name).option("--platforms <ids>", "Comma-separated platform IDs").option("--hooks", "Install opt-in session-start hooks")
      .option("--root-gitignore", "维护根 .gitignore 中的 PINNI 区块")
      .option("--no-root-gitignore", "停止维护根 .gitignore，保留现有内容").option("--dry-run", "只读预览，不写入");
    if (name === "init") command.description("初始化项目；检测到旧框架或旧指令时先预览，使用 --text 查看整理指引")
      .option("-u, --user <name>", "登记本机用户（默认已登记姓名或 Git user.name）")
      .option("--proposal <file>", "预览整理方案 JSON；- 从标准输入读取")
      .option("--apply", "确认已停止旧写入者，应用已审阅的迁移")
      .option("--expect <revision>", "与 --apply 同用，指定最终预览版本");
    else command.description("更新 Pinni 模板；旧项目请先运行 pinni init");
    command.action((options) => wrap(program, () => {
      const result = initialize(runtime(program), name, { ...options, platforms: options.platforms?.split(",") });
      if (result.status === "INIT_REVIEW_REQUIRED" && !options.dryRun && !options.proposal) process.exitCode = 2;
      return result;
    }));
  }
  program.command("platforms").action(() => wrap(program, platformReport));
  program.command("native").requiredOption("--input <file>").action((options) => wrap(program, () => nativeAdvice(inputFile(options.input))));
  program.command("hook").action(() => wrap(program, () => {
    const env = runtime(program);
    const payload: unknown = JSON.parse(fs.readFileSync(0, "utf8"));
    return hookOutput(env.root, env.platform, payload);
  }));
  program.command("guide [topic]").action((topic = "collaboration") => wrap(program, () => {
    if (topic !== "collaboration") throw new LiteError("UNKNOWN_TOPIC", "可用指南：collaboration");
    return { topic, content: COLLABORATION_GUIDE };
  }));
  program.command("status").action(() => wrap(program, () => projectStatus(runtime(program).root)));
  sessionCommands(program);
  policyCommands(program);
  program.command("recover <transaction>").option("--rollback").action((id: string, options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    return recover(env.root, id, options.rollback);
  }));
}

function projectStatus(root: string): JsonObject {
  const local = ".pinni/.local";
  const { tasks, warnings } = listTasks(root);
  function inspect<T>(label: string, read: () => T): T | null {
    try { return read(); }
    catch (error) {
      warnings.push(`${label}：${error instanceof SyntaxError ? "JSON 格式错误" : String(error)}`);
      return null;
    }
  }
  const initialized = inspect("项目配置", () => readConfig(root) !== null);
  const manifest = inspect("模板清单 .pinni/.pinni-templates.json", () => readManifest((key) => readText(root, key)));
  const plan = initialized && manifest ? inspect("模板更新", () => planInstall(root)) : null;
  for (const conflict of plan?.conflicts ?? []) warnings.push(`模板冲突：${conflict}`);
  const locks = entries(root, `${local}/locks`).map((entry) => entry.name);
  const pendingTransactions: string[] = [];
  for (const entry of entries(root, `${local}/transactions`)) {
    if (!entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    const tx = inspect(`事务 ${entry.name}`, () => readTransaction(root, id));
    if (tx?.state === "pending") pendingTransactions.push(id);
  }
  if (locks.length) warnings.push("存在写锁，请确认对应进程是否仍在运行。");
  if (pendingTransactions.length) warnings.push("存在未完成事务，请核对后用 pinni recover <id> 恢复。");
  const localIgnored = inspect("Git 忽略规则", () => git(root, ["check-ignore", "--", `${local}/`]) !== "");
  if (initialized && localIgnored === false) warnings.push("Git 未忽略 .pinni/.local/，请检查忽略规则。");
  return {
    initialized, platforms: manifest?.platforms ?? null, hooks: manifest?.hooks ?? null,
    hasSpecIndex: inspect("规范索引", () => readText(root, ".pinni/spec/index.md") !== null),
    templateUpdatesNeeded: plan?.changes.length ?? null,
    user: inspect("登记用户", () => readLocalUser(root)) ?? null, sessions: listSessions(root, warnings), localIgnored,
    activeTasks: tasks.map((task) => task.meta).filter((meta) => !["done", "cancelled"].includes(meta.status)),
    policy: inspect("提交授权", () => readPolicy(root)), locks, pendingTransactions, warnings,
  };
}

function sessionCommands(program: Command): void {
  const command = program.command("session");
  command.command("list").action(() => wrap(program, () => {
    const warnings: string[] = [];
    return { sessions: listSessions(runtime(program).root, warnings), warnings };
  }));
  command.command("new").option("--view <view>", "execute | verify", "execute").action((options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    if (!["execute", "verify"].includes(options.view)) throw new LiteError("INVALID_VIEW", "新会话视图请选择 execute 或 verify");
    return { ...createSession(env.root, { human: actor(env), platform: env.platform }, env.nativeId, options.view), sessionSource: "new" };
  }));
}

function policyCommands(program: Command): void {
  const policy = program.command("policy");
  policy.command("show").action(() => wrap(program, () => ({ schemaVersion: 1, policy: readPolicy(runtime(program).root) })));
  policy.command("grant").requiredOption("--scope <scope>", "records or task").requiredOption("--duration <duration>", "session, task or repo-user").option("--task <id>").requiredOption("--ack <consent>", "Human authorization: allow-local-commits").action((options) => wrap(program, () => {
    const env = runtime(program); writable(env);
    return grantPolicy(env.root, { ...options, session: env.session });
  }));
  policy.command("revoke").action(() => wrap(program, () => {
    const env = runtime(program); writable(env);
    revokePolicy(env.root);
    return { schemaVersion: 1, revoked: true };
  }));
}

export function requiredTask(id: unknown): string {
  return requiredText(id, "task");
}
