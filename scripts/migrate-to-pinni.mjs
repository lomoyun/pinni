// 兼容旧入口。迁移实现随 CLI 分发；源码仓库先运行 pnpm build。
import fs from "node:fs";
import { migrateDirectory } from "../packages/cli/dist/migration.js";

try {
  const [repo, mode = "--dry-run", flag, user, ...extra] = process.argv.slice(2);
  if (!repo || extra.length || !["--apply", "--dry-run"].includes(mode)
      || (flag !== undefined && (flag !== "--user" || !user || mode !== "--apply"))) {
    throw new Error("node scripts/migrate-to-pinni.mjs <repo-root> [--dry-run | --apply [--user <name>]]");
  }
  console.log(JSON.stringify(migrateDirectory(fs.realpathSync(repo), mode === "--apply", user), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
