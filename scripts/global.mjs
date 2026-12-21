import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fs.realpathSync.native(fileURLToPath(new URL("../", import.meta.url)));
const windows = process.platform === "win32";
const entry = windows ? "pinni.cmd" : "pinni";
const launcher = windows
  ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\nnode "%~dp0.pinni-cli\\pinni.cjs" %*\r\nexit /b %errorlevel%\r\n'
  : '#!/bin/sh\nexec node "$(dirname "$0")/.pinni-cli/pinni.cjs" "$@"\n';
const payload = ["pinni.cjs", "LICENSE", "COPYRIGHT", "THIRD_PARTY_NOTICES"];
const files = [...payload, "install.json"];
const owner = "lomoyun/pinni";
const pnpm = process.env.npm_execpath;
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const read = (file) => fs.readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const describe = ({ version, commit }) => `${version} (${commit.slice(0, 12)})`;

function run(command, args, cwd = root, stdio = "pipe") {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", windowsHide: true, stdio });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} ${args.join(" ")} 失败：${result.stderr?.trim() || result.stdout?.trim() || result.status}`);
  }
  return result.stdout?.trim();
}

const git = (...args) => run("git", args);
const pathDirs = process.env.PATH.split(path.delimiter).map((dir) => path.resolve(dir.replace(/^"|"$/g, "")));

function globalBin() {
  if (Number(process.versions.node.split(".")[0]) < 20) throw new Error("需要 Node.js 20 或更高版本。");
  if (!pnpm || !/^10\./.test(run(process.execPath, [pnpm, "--version"]))) throw new Error("请使用 pnpm 10。");
  try {
    const bin = run(process.execPath, [pnpm, "bin", "-g"]);
    if (!path.isAbsolute(bin) || !pathDirs.some((dir) => path.relative(dir, bin) === "")) {
      throw new Error(`全局命令目录不在 PATH 中：${bin}`);
    }
    return path.resolve(bin);
  } catch (error) {
    const hint = windows
      ? "请在 Windows 用户环境变量 Path 中加入 pnpm 全局命令目录，然后重新打开终端。"
      : '请在 Shell 配置中将 pnpm 全局命令目录加入 PATH（如 export PATH="$PNPM_HOME:$PATH"），然后重新打开终端。';
    throw new Error(`${error.message}\n${hint}用 pnpm bin -g 核对路径。`);
  }
}

function checkCommands(bin) {
  const extensions = windows
    ? new Set(["", ".cmd", ".bat", ".exe", ".ps1", ...(process.env.PATHEXT ?? "").toLowerCase().split(";")])
    : [""];
  for (const dir of pathDirs) {
    for (const ext of extensions) {
      const file = path.join(dir, `pinni${ext}`);
      if (path.relative(file, path.join(bin, entry)) === "") continue;
      const info = stat(file);
      if (info && (windows || info.isSymbolicLink() || (info.isFile() && (info.mode & 0o111)))) {
        throw new Error(`发现其他来源的 pinni 命令：${file}。请先处理冲突。`);
      }
    }
  }
}

// 只接管本工具写出的文件。按安装时的内容识别本地编辑，不从清单读取删除路径。
function revision(dir, { version, commit }) {
  const hash = createHash("sha256").update(JSON.stringify([version, commit]));
  for (const file of payload) hash.update(fs.readFileSync(path.join(dir, file)));
  return hash.digest("hex");
}

function installed(bin) {
  const cmd = path.join(bin, entry);
  const dir = path.join(bin, ".pinni-cli");
  const command = stat(cmd);
  if (command && (!command.isFile() || read(cmd) !== launcher)) {
    throw new Error(`启动入口来自其他工具或已被修改：${cmd}。请先备份并核对。`);
  }
  const directory = stat(dir);
  if (!command && !directory) return null;
  // 卸载会留下用户自行添加的文件。
  if (!command && directory?.isDirectory() && !files.some((file) => stat(path.join(dir, file)))) return null;
  if (!directory?.isDirectory() || !command || !files.every((file) => stat(path.join(dir, file))?.isFile())) {
    throw new Error(`无法确认全局安装归属或文件不完整：${dir}`);
  }
  const meta = json(path.join(dir, "install.json"));
  if (meta.owner !== owner || meta.revision !== revision(dir, meta)) {
    throw new Error(`全局安装归属不符或文件已修改：${dir}。请先备份并核对。`);
  }
  return meta;
}

function checkMain() {
  if (git("branch", "--show-current") !== "main") throw new Error("请在 main 分支升级。");
  if (git("status", "--porcelain", "--untracked-files=all")) throw new Error("源码有未提交修改，请先处理。");
  const url = git("remote", "get-url", "--all", "origin");
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)lomoyun\/pinni(?:\.git)?\/?$/i.test(url)) {
    throw new Error("origin 必须指向 GitHub 官方仓库 lomoyun/pinni。");
  }
}

function fastForward() {
  checkMain();
  git("fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
  checkMain();
  const head = git("rev-parse", "HEAD");
  const target = git("rev-parse", "refs/remotes/origin/main");
  if (head === target) return;
  if (git("merge-base", head, target) !== head) throw new Error("本地 main 领先或历史分叉，无法快进。");
  git("merge", "--ff-only", "--no-overwrite-ignore", target);
  console.log(`源码已快进到 ${target.slice(0, 12)}。`);
}

function notice(workspace, dependency) {
  const dir = path.join(root, "packages", workspace, "node_modules", dependency);
  const { name, version, license } = json(path.join(dir, "package.json"));
  return `${name} ${version} (${license})\n\n${read(path.join(dir, "LICENSE")).trim()}\n`;
}

async function build(stage, source) {
  run(process.execPath, [pnpm, "install", "--frozen-lockfile"], root, "inherit");
  console.log("✓ 依赖安装完成");
  run(process.execPath, [pnpm, "build"], root, "inherit");
  const { buildSync } = await import("esbuild");
  const bundle = path.join(stage, "pinni.cjs");
  buildSync({
    entryPoints: [path.join(root, "packages/cli/bin/pinni.js")],
    outfile: bundle, bundle: true, platform: "node", target: "node20", format: "cjs",
  });
  for (const file of ["LICENSE", "COPYRIGHT"]) fs.copyFileSync(path.join(root, file), path.join(stage, file));
  const notices = [notice("cli", "commander"), notice("core", "yaml")];
  fs.writeFileSync(path.join(stage, "THIRD_PARTY_NOTICES"), notices.join("\n"));
  const meta = { owner, ...source, revision: revision(stage, source) };
  fs.writeFileSync(path.join(stage, "install.json"), JSON.stringify(meta, null, 2) + "\n");
  console.log("✓ Pinni 构建完成");
  if (run(process.execPath, [bundle, "--version"], stage) !== source.version) {
    throw new Error("候选版本与 CLI 包版本不一致。");
  }
  run(process.execPath, [bundle, "--help"], stage);
  run(process.execPath, [bundle, "init", "--dry-run", "-u", "pinni"], stage);
}

function verify(version, cwd) {
  const active = windows
    ? run("cmd.exe", ["/d", "/c", "pinni", "--version"], cwd)
    : run("pinni", ["--version"], cwd);
  if (active !== version) throw new Error(`pinni --version 返回 ${active}，预期 ${version}。`);
  console.log("✓ 可用性验证通过");
}

// 候选、备份和目标同卷。只撤销本次成功的文件操作，回退失败时保留备份。
async function withStaging(bin, apply) {
  const work = fs.mkdtempSync(path.join(bin, ".pinni-stage-"));
  const undo = [];
  let keepBackup = false;
  try {
    await apply(work, undo);
  } catch (error) {
    if (!undo.length) throw error;
    try {
      for (const restore of undo.reverse()) restore();
    } catch (recovery) {
      keepBackup = true;
      throw new Error(`${error.message}\n恢复失败：${recovery.message}。请保留备份目录：${work}`);
    }
    throw new Error(`${error.message}\n已撤销本次更改，恢复原状。`);
  } finally {
    if (!keepBackup) fs.rmSync(work, { recursive: true, force: true });
  }
}

// 快进后在同一把锁下重新加载此文件，不沿用旧的打包、验证或替换逻辑。
export async function install(bin, previous, updating) {
  const source = {
    version: json(path.join(root, "packages/cli/package.json")).version,
    commit: git("rev-parse", "HEAD"),
  };
  if (previous && previous.version === source.version && previous.commit === source.commit) {
    verify(source.version, bin);
    console.log(`Pinni ${describe(source)} 已安装，无需重复安装。`);
    return;
  }
  if (previous && !updating) {
    throw new Error(`已安装 Pinni ${describe(previous)}。请使用 pnpm update:global 升级。`);
  }
  await withStaging(bin, async (work, undo) => {
    const stage = path.join(work, "candidate");
    fs.mkdirSync(stage);
    await build(stage, source);
    if (updating) checkMain();
    if (source.commit !== git("rev-parse", "HEAD") || installed(bin)?.revision !== previous?.revision) {
      throw new Error("构建期间源码提交或全局安装发生变化，请重新执行。");
    }
    checkCommands(bin);
    const dir = path.join(bin, ".pinni-cli");
    if (!stat(dir)) {
      fs.mkdirSync(dir);
      undo.push(() => fs.rmdirSync(dir));
    }
    // 升级不动入口，rename 使读者只会打开完整的新/旧单文件。首次注册用硬链接拒绝覆盖。
    for (const file of files) {
      const target = path.join(dir, file);
      const candidate = path.join(stage, file);
      if (previous) {
        const backup = path.join(work, file);
        fs.copyFileSync(target, backup);
        fs.renameSync(candidate, target);
        undo.push(() => fs.renameSync(backup, target));
      } else {
        fs.linkSync(candidate, target);
        undo.push(() => fs.unlinkSync(target));
      }
    }
    if (!previous) {
      const cmd = path.join(bin, entry);
      const tmp = path.join(stage, entry);
      fs.writeFileSync(tmp, launcher, { mode: 0o755 });
      fs.linkSync(tmp, cmd);
      undo.push(() => fs.unlinkSync(cmd));
    }
    console.log("✓ 全局命令注册成功");
    verify(source.version, work);
  });
  if (previous) console.log(`Pinni 升级成功：${describe(previous)} → ${describe(source)}`);
  else console.log(`Pinni ${source.version} 安装成功\n\n进入任意项目目录，执行 pinni init 即可开始使用。`);
}

async function uninstall(bin) {
  const dir = path.join(bin, ".pinni-cli");
  await withStaging(bin, (work, undo) => {
    for (const file of [entry, ...files]) {
      const target = path.join(file === entry ? bin : dir, file);
      const backup = path.join(work, file);
      fs.renameSync(target, backup);
      undo.push(() => fs.renameSync(backup, target));
    }
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  });
  console.log("已卸载 Pinni。项目数据已保留。若曾启用 Hook，请在对应宿主配置中移除失效的 pinni hook 引用。");
}

async function main(action) {
  if (!["install", "update", "uninstall"].includes(action)) throw new Error("请使用 pnpm install:global、update:global 或 uninstall:global。");
  const bin = globalBin();
  if (action === "uninstall" && !stat(bin)) return console.log("Pinni 未安装。");
  const relative = path.relative(root, stat(bin) ? fs.realpathSync.native(bin) : bin);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)) {
    throw new Error("请将 pnpm 全局命令目录设在 Pinni 源码目录之外。");
  }
  fs.mkdirSync(bin, { recursive: true });
  const lock = path.join(bin, ".pinni-cli.lock");
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`存在安装锁：${lock}，请确认没有其他安装操作。`);
    throw new Error(`无法写入全局命令目录 ${bin}：${error.message}`);
  }
  try {
    const previous = installed(bin);
    if (action === "uninstall") {
      if (!previous) return console.log("Pinni 未安装。");
      return await uninstall(bin);
    }
    checkCommands(bin);
    if (path.relative(root, fs.realpathSync.native(git("rev-parse", "--show-toplevel"))) !== "") {
      throw new Error("请在 Pinni 的独立 Git 源码目录中执行。");
    }
    console.log("✓ 环境检查通过");
    if (action === "install") return await install(bin, previous, false);
    if (!previous) throw new Error("请先执行 pnpm install:global。");
    fastForward();
    const updated = await import(`${import.meta.url}?updated`);
    await updated.install(bin, previous, true);
  } finally {
    fs.rmdirSync(lock);
  }
}

if (!new URL(import.meta.url).search) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
