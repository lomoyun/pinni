import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("请使用 pnpm smoke:global");
// Reuse the dependency cache, not the user's global command directory.
const store = execFileSync(process.execPath, [pnpm, "store", "path"], { cwd: root, encoding: "utf8", windowsHide: true }).trim();
const windows = process.platform === "win32";
const entry = windows ? "pinni.cmd" : "pinni";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pinni-global-"));
const upstream = path.join(temp, "upstream");
const repo = path.join(temp, "Pinni 源码");
const project = path.join(temp, "业务 项目");
const bin = path.join(temp, "全局 bin");
const cmd = path.join(bin, entry);
const dir = path.join(bin, ".pinni-cli");
const meta = () => JSON.parse(read(path.join(dir, "install.json")));
const read = (file) => fs.readFileSync(file, "utf8");
const basePath = process.env.PATH.split(path.delimiter).filter((dir) =>
  ![entry, "pinni", "pinni.exe", "pinni.ps1", "pinni.bat"].some((name) => fs.existsSync(path.join(dir, name)))
).join(path.delimiter);

const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(GIT_|PINNI_|SMOKE_|PATH$|PNPM_HOME$|npm_config_(global_bin|store)_dir$)/i.test(key))),
  PNPM_HOME: bin,
  npm_config_global_bin_dir: bin,
  npm_config_store_dir: path.dirname(store),
  PATH: [bin, basePath].join(path.delimiter),
  GIT_CONFIG_GLOBAL: path.join(temp, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  SMOKE_REMOTE: upstream.replaceAll("\\", "/"),
};

function run(command, args, cwd, { fail, extra, input } = {}) {
  const result = spawnSync(command, args, {
    cwd, env: { ...env, ...extra }, input, encoding: "utf8", windowsHide: true, timeout: 180_000,
  });
  const log = `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`;
  if (result.error) throw result.error;
  if (fail) {
    assert(result.status > 0, log);
    assert.match(result.stdout + result.stderr, fail, log);
    return log;
  }
  assert.equal(result.status, 0, log);
  return result.stdout.trim();
}

const git = (cwd, ...args) => run("git", args, cwd);
const manage = (action, fail, extra) => run(process.execPath, [pnpm, `${action}:global`], repo, { fail, extra });
const pinni = (args, opts) => windows
  ? run("cmd.exe", ["/d", "/c", "pinni", ...args], project, opts)
  : run("pinni", args, project, opts);
const cli = (...args) => JSON.parse(pinni(args));

function commit(cwd, message, files) {
  git(cwd, "add", "--", ...files);
  git(cwd, "-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "commit", "-qm", message);
  return git(cwd, "rev-parse", "HEAD");
}

function fixture() {
  for (const dir of [bin, project, upstream]) fs.mkdirSync(dir);
  const source = [".gitignore", ".gitattributes", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
    "COPYRIGHT", "LICENSE", "scripts", "packages"];
  for (const file of source) {
    fs.cpSync(path.join(root, file), path.join(upstream, file), {
      recursive: true, filter: (file) => !["node_modules", "dist", "coverage"].includes(path.basename(file)),
    });
  }
  git(upstream, "init", "-q", "-b", "main");
  const initial = commit(upstream, "initial", source);
  git(temp, "clone", "-q", upstream, repo);
  assert(!fs.existsSync(path.join(repo, "node_modules")));
  assert.equal(run(process.execPath, [pnpm, "bin", "-g"], repo), bin);
  // Exercise the real origin checks and fetch. Git's SSH transport serves only the local fixture.
  git(repo, "config", "ssh.variant", "ssh");
  git(repo, "config", "core.sshCommand", `sh -c 'exec git upload-pack "$SMOKE_REMOTE"'`);
  git(project, "init", "-q");
  git(project, "config", "user.name", "本地 用户");
  return initial;
}

function useProject(version) {
  const away = path.join(temp, "moved");
  fs.renameSync(repo, away);
  try {
    assert.equal(pinni(["--version"]), version);
    assert.match(pinni(["--help"]), /task/);
    const legacy = path.join(project, "legacy");
    fs.mkdirSync(path.join(legacy, ".tll"), { recursive: true });
    fs.writeFileSync(path.join(legacy, "AGENTS.md"), "<!-- TLL:START -->\n禁止推送。\n<!-- TLL:END -->");
    const start = ["--root", "legacy", "init", "-u", "smoke"];
    const preview = cli(...start, "--dry-run");
    assert.equal(preview.proposalRequired, true);
    const input = JSON.stringify({ baseRevision: preview.revision, agents: "禁止推送。", decisions: ["保留推送限制"] });
    const proposal = [...start, "--proposal", "-"];
    const review = JSON.parse(pinni(proposal, { input }));
    assert(review.canApply);
    assert(!fs.existsSync(path.join(legacy, ".pinni")));
    assert(JSON.parse(pinni([...proposal, "--apply", "--expect", review.revision], { input })).applied);
    assert.match(read(path.join(legacy, "AGENTS.md")), /^禁止推送。\n<!-- PINNI:START -->/);
    assert.deepEqual(cli(...start).changed, []);
    assert.equal(cli("init").user, "本地 用户");
    const status = cli("status");
    assert.equal(status.initialized, true);
    assert.deepEqual(status.hooks, []);
    const task = cli("task", "new", "导出 零值", "--start", "--id", "sample", "--brief", "保留 0");
    assert.equal(task.task.meta.title, "导出 零值");
    assert.match(JSON.stringify(cli("context", "sample")), /保留 0/);
    assert.equal(cli("task", "finish", "sample", "--expect", task.task.revision, "--summary", "验收 完成").git.status, "off");
    assert.equal(cli("context", "sample").task.status, "done");
    assert(JSON.parse(pinni(["hook"], { input: "{}" })).hookSpecificOutput);
    pinni(["task", "show", "missing"], { fail: /NOT_FOUND/ });
  } finally {
    fs.renameSync(away, repo);
  }
}

function upgrade(initial) {
  const original = meta();
  const oldBundle = read(path.join(dir, "pinni.cjs"));
  function stillInstalled() {
    assert.deepEqual(meta(), original);
    assert.equal(read(path.join(dir, "pinni.cjs")), oldBundle);
    assert.equal(pinni(["--version"]), original.version);
  }

  manage("update", /origin 必须/);
  git(repo, "remote", "set-url", "origin", "git@github.com:lomoyun/pinni.git");
  manage("update", /fetch/, { SMOKE_REMOTE: path.join(temp, "unreachable") });
  git(repo, "switch", "-qc", "topic");
  manage("update", /main 分支/);
  git(repo, "switch", "-q", "main");
  const untracked = path.join(repo, "keep.txt");
  fs.writeFileSync(untracked, "user");
  manage("update", /未提交/);
  assert.equal(read(untracked), "user");
  fs.unlinkSync(untracked);
  assert.equal(git(repo, "rev-parse", "HEAD"), initial);
  stillInstalled();

  // Same version, different commit. Failure switches live only in this disposable upstream.
  fs.appendFileSync(path.join(upstream, "scripts/clean.mjs"),
    '\nif (process.env.SMOKE_BUILD) throw new Error("build-fixture");\n');
  fs.appendFileSync(path.join(upstream, "packages/cli/bin/pinni.js"), `
if (process.argv.includes("--help")) console.log("upgraded-fixture");
if (process.env.SMOKE_CANDIDATE && process.argv.includes("--dry-run")) {
  throw new Error("candidate-fixture");
}
if (process.env.SMOKE_VERIFY && process.argv[1].includes(".pinni-cli")) {
  console.error("verify-fixture");
  process.exitCode = 1;
}
`);
  const installer = path.join(upstream, "scripts/global.mjs");
  fs.writeFileSync(installer, read(installer).replace("依赖安装完成", "updated-builder"));
  const next = commit(upstream, "same version", ["scripts/clean.mjs", "scripts/global.mjs", "packages/cli/bin/pinni.js"]);
  assert.match(manage("update", /build-fixture/, { SMOKE_BUILD: "1" }), /updated-builder/);
  assert.equal(git(repo, "rev-parse", "HEAD"), next);
  stillInstalled();
  manage("install", /pnpm update:global/);
  const rejected = manage("update", /candidate-fixture/, { SMOKE_CANDIDATE: "1" });
  assert.doesNotMatch(rejected, /全局命令注册成功/);
  stillInstalled();
  assert.match(manage("update", /verify-fixture/, { SMOKE_VERIFY: "1" }), /恢复原状/);
  stillInstalled();
  const report = manage("update");
  assert.match(report, /updated-builder/);
  assert(report.includes(initial.slice(0, 12)) && report.includes(next.slice(0, 12)));
  assert.equal(meta().version, original.version);
  assert.equal(meta().commit, next);
  assert.notEqual(read(path.join(dir, "pinni.cjs")), oldBundle);
  assert.match(pinni(["--help"]), /upgraded-fixture/);
  assert.match(manage("update"), /无需重复安装/);
  assert.equal(cli("context", "sample").task.status, "done");

  fs.writeFileSync(untracked, "ahead");
  const ahead = commit(repo, "ahead", ["keep.txt"]);
  manage("update", /无法快进/);
  fs.writeFileSync(path.join(upstream, "next.txt"), "diverged");
  commit(upstream, "diverged", ["next.txt"]);
  manage("update", /无法快进/);
  assert.equal(git(repo, "rev-parse", "HEAD"), ahead);
  assert.equal(meta().commit, next);
  assert.equal(pinni(["--version"]), original.version);
}

try {
  const initial = fixture();
  const tll = path.join(bin, windows ? "tll.cmd" : "tll");
  fs.writeFileSync(tll, "legacy");
  manage("install", /PATH|Path/, { PATH: basePath });
  assert(!fs.existsSync(dir));
  fs.writeFileSync(cmd, "foreign", { mode: 0o755 });
  manage("install", /其他工具/);
  assert.equal(read(cmd), "foreign");
  fs.unlinkSync(cmd);
  const shadow = path.join(temp, entry);
  fs.writeFileSync(shadow, "foreign", { mode: 0o755 });
  manage("install", /其他来源/, { PATH: [temp, env.PATH].join(path.delimiter) });
  assert.equal(read(shadow), "foreign");
  const lock = path.join(bin, ".pinni-cli.lock");
  fs.mkdirSync(lock);
  manage("install", /安装锁/);
  fs.rmdirSync(lock);
  manage("update", /请先执行/);
  assert.match(manage("install"), /安装成功/);
  assert.equal(meta().commit, initial);
  for (const name of ["COPYRIGHT", "LICENSE"]) assert.equal(read(path.join(dir, name)), read(path.join(repo, name)));
  const notices = read(path.join(dir, "THIRD_PARTY_NOTICES"));
  assert.match(notices, /commander .*MIT/);
  assert.match(notices, /yaml .*ISC/);
  assert.match(manage("install"), /无需重复安装/);
  useProject(meta().version);
  console.log("✓ 首次安装、路径、同名命令、安装锁、跨目录调用、移走源码后 TLL 整理迁移与任务生命周期");
  upgrade(initial);
  console.log("✓ 快进、同版本升级、网络和分支异常、构建失败重试与注册后回退");

  const launcher = read(cmd);
  fs.appendFileSync(cmd, "edited");
  manage("uninstall", /已被修改/);
  assert.equal(read(cmd), launcher + "edited");
  fs.writeFileSync(cmd, launcher);
  const keep = path.join(dir, "user.txt");
  fs.writeFileSync(keep, "keep");
  cli("update", "--platforms", "codex", "--hooks");
  const trace = path.join(project, ".pinni/tasks/sample/trace");
  const retained = ["AGENTS.md", ".codex/hooks.json", ".pinni/tasks/sample/task.md"].map((file) => path.join(project, file));
  retained.push(path.join(trace, fs.readdirSync(trace)[0]));
  const before = retained.map(read);
  fs.renameSync(path.join(repo, "node_modules"), path.join(temp, "removed-deps"));
  assert.match(manage("uninstall"), /Hook/);
  assert(!fs.existsSync(cmd));
  assert.deepEqual(fs.readdirSync(dir), ["user.txt"]);
  assert.match(manage("uninstall"), /未安装/);
  assert.deepEqual(retained.map(read), before);
  assert.equal(read(tll), "legacy");
  assert.equal(read(keep), "keep");
  console.log("✓ 无依赖卸载、重复操作、入口保护、项目数据和 tll 保留");
} finally {
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
