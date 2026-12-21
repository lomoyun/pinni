// 一键从 Trellis (.trellis/) 或 TLL (.tll/) 迁移到 Pinni (.pinni/) 的友好入口。
// 用法：pnpm migrate <目标项目路径> [--dry-run | --apply] [--user <姓名>] [--json]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pinniBin = path.join(repoRoot, "packages", "cli", "bin", "pinni.js");

function usage() {
  return [
    "用法：pnpm migrate <目标项目路径> [--dry-run | --apply] [--user <姓名>] [--json]",
    "  --dry-run      默认模式：只预览变更，不改任何文件",
    "  --apply        执行迁移，并在完成后运行 pinni status 校验",
    "  --user <姓名>  配合 --apply 在迁移后顺手登记本机用户名",
    "  --json         原样输出底层 JSON 结果",
  ].join("\n");
}

function parseArgs(argv) {
  let target;
  let mode = "--dry-run";
  let user;
  let asJson = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "--dry-run" || arg === "--apply") mode = arg;
    else if (arg === "--json") asJson = true;
    else if (arg === "-u" || arg === "--user") {
      user = argv[++i];
      if (!user || user.startsWith("-")) throw new Error("--user 需要提供非空姓名");
    } else if (arg.startsWith("-")) throw new Error(`未知参数：${arg}\n\n${usage()}`);
    else if (!target) target = arg;
    else throw new Error(`多余的位置参数：${arg}\n\n${usage()}`);
  }
  if (!target) throw new Error(`请指定目标项目路径。\n\n${usage()}`);
  if (user && mode !== "--apply") throw new Error("--user 仅配合 --apply 使用");
  return { help: false, target, mode, user, asJson };
}

function ensureBuilt() {
  const ready = fs.existsSync(path.join(repoRoot, "packages", "core", "dist", "index.js"))
    && fs.existsSync(path.join(repoRoot, "packages", "cli", "dist", "migration.js"));
  if (ready) return;
  console.error("检测到尚未构建 Pinni，正在自动执行 pnpm build ...");
  const pnpm = process.env.npm_execpath;
  const built = spawnSync(pnpm ? process.execPath : "pnpm", pnpm ? [pnpm, "build"] : ["build"], {
    cwd: repoRoot, stdio: ["ignore", 2, 2], windowsHide: true, shell: !pnpm && process.platform === "win32",
  });
  if (built.status !== 0) throw new Error("pnpm build 失败，请先在本仓库排查构建错误。");
}

function listLegacyResidue(targetRoot) {
  const notes = [];
  for (const rel of [".pinni/workflow.md", ".pinni/.version", ".pinni/scripts", ".pinni/agents"]) {
    if (fs.existsSync(path.join(targetRoot, rel))) notes.push(rel);
  }
  const attrs = path.join(targetRoot, ".gitattributes");
  if (fs.existsSync(attrs) && /\.trellis\//i.test(fs.readFileSync(attrs, "utf8"))) {
    notes.push(".gitattributes（含旧 .trellis/ 规则）");
  }
  return notes;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    process.exit(0);
  }
  ensureBuilt();
  const targetRoot = fs.realpathSync(opts.target);
  const { migrateDirectory } = await import("../packages/cli/dist/migration.js");
  const data = migrateDirectory(targetRoot, opts.mode === "--apply", opts.user);
  if (opts.asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else if (opts.mode === "--dry-run") {
    console.log(`迁移预览：${targetRoot}`);
    console.log(`检测到旧目录：${data.source}`);
    console.log("计划移动：");
    for (const move of data.moves) console.log(`  - ${move.from} -> ${move.to}`);
    const added = data.changes.filter((c) => c.before === null && c.after !== null);
    const updated = data.changes.filter((c) => c.before !== null && c.after !== null);
    const removed = data.changes.filter((c) => c.after === null);
    console.log(`计划文件变更（共 ${data.changes.length} 项：新增 ${added.length} / 更新 ${updated.length} / 清理 ${removed.length}）：`);
    for (const change of data.changes) {
      const tag = change.after === null ? "清理" : change.before === null ? "新增" : "更新";
      console.log(`  - [${tag}] ${change.path}`);
    }
    if (data.blockers.length) console.log(data.blockers.join("\n"), "\n请运行 pinni init --text 查看整理指引。");
    else console.log(`\n确认无误后执行：\n  pnpm migrate "${targetRoot}" --apply`);
  } else {
    reportApplied(data, opts, targetRoot);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

function reportApplied(data, opts, targetRoot) {
  console.log(`迁移完成：${targetRoot}`);
  console.log(`事务 ID：${data.transaction}`);
  console.log("已移动：");
  for (const move of data.moves) console.log(`  - ${move.from} -> ${move.to}`);
  console.log(`已更新文件（${data.changed.length} 项）：${data.changed.join("、")}`);

  if (opts.user) {
    console.log(`\n已登记本机用户：${opts.user}`);
  }

  const status = spawnSync(process.execPath, [pinniBin, "--root", targetRoot, "status", "--text"], {
    encoding: "utf8",
    windowsHide: true,
  });
  console.log("\n=== 迁移后状态检查 ===");
  if (status.status !== 0) throw new Error(`迁移后的状态检查失败：${status.error ?? status.stderr ?? status.stdout}`);
  process.stdout.write(status.stdout);

  const residue = listLegacyResidue(targetRoot);
  if (residue.length) {
    console.log("\n可选人工清理（来自旧完整版 Trellis，Pinni 不再使用，不影响运行）：");
    for (const item of residue) console.log(`  - ${item}`);
  }
  console.log("\n下一步：在目标项目检查 git status / git diff，确认无误后再提交。");
}
