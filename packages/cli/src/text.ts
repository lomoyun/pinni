import { handoffPath, handoffText, object, type JsonObject, type TraceEvent } from "@pinni/core";

function rows(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(object) : [];
}

function taskLine(meta: JsonObject): string {
  const statuses: Record<string, string> = { draft: "草稿", doing: "进行中", blocked: "阻塞", done: "已完成", cancelled: "已取消" };
  return `${meta.id}  ${statuses[String(meta.status)]}  ${meta.title}`;
}

function sessionLine(session: JsonObject): string {
  return [session.id, object(session.actor).human, session.task ?? "未绑定", session.view ?? "execute", session.updatedAt].join("  ");
}

function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join("、") || "无";
  if (value === undefined || value === null) return "无";
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${key}: ${show(item)}`).join("  ");
  return String(value);
}

function traceLines(content: string): string[] {
  const trace = object(JSON.parse(content));
  const evidence = trace.evidence ? object(trace.evidence) : trace;
  const lines = [`版本：${trace.revision}`];
  if (trace.type) lines.unshift(`${trace.type} · ${trace.at} · ${show(trace.actor)}\n${trace.summary}`);
  if (trace.collected) lines.push(`基线：${show(object(trace.collected).baseCommit)}`);
  if (evidence.files) lines.push(`申报文件：${show(evidence.files)}`);
  if (evidence.blockers) lines.push(`阻塞：${show(evidence.blockers)}`);
  if (evidence.unverified) lines.push(`未验证：${show(evidence.unverified)}`);
  if (evidence.tried) lines.push(`已试方案与结果：${show(evidence.tried)}`);
  if (evidence.next) lines.push(`前任建议下一步（非硬约束）：${show(evidence.next)}`);
  if (Array.isArray(evidence.reportedChecks) && evidence.reportedChecks.length) {
    lines.push("报告的检查：", ...evidence.reportedChecks.map((item) => `  - ${show(item)}`));
  }
  return lines;
}

export function formatText(data: JsonObject): string {
  const lines: string[] = [];
  if (data.error) {
    const error = object(data.error);
    return `错误 ${error.code}：${error.message}` + (error.currentRevision ? `\n当前版本：${error.currentRevision}` : "");
  }
  if (data.topic) return String(data.content);
  if (data.status === "INIT_REVIEW_REQUIRED") {
    const evidence = object(data.evidence);
    lines.push("迁移预览 · INIT_REVIEW_REQUIRED（未写入）", data.source ? `检测到旧目录：${data.source}` : "检测到旧工作流指令",
      ...rows(data.moves).map((item) => `移动：${item.from} → ${item.to}`),
      ...rows(evidence.blocks).map((item) => `旧区块：${item.path}:${item.line}` + (rows(data.changes).some((edit) => edit.path === item.path) ? "" : "\n" + String(item.text))),
      ...rows(evidence.directives).map((item) => `旧指令：${item.path}:${item.line}  ${item.text}`));
    for (const item of rows(data.changes)) {
      const key = String(item.path);
      lines.push(`\n[${item.after === null ? "清理" : item.before === null ? "新增" : "更新"}] ${key}`);
      if (key.startsWith(".pinni/.local/backups/")) continue;
      if (item.before !== null) lines.push("原文：", String(item.before));
      if (item.after !== null) lines.push("拟写入：", String(item.after));
    }
    for (const note of data.decisions as string[]) lines.push("整理去向：" + note);
    for (const note of data.questions as string[]) lines.push("待确认：" + note);
    for (const note of data.warnings as string[]) lines.push("提示：" + note);
    for (const note of data.blockers as string[]) lines.push("需处理：" + note);
    lines.push(`\n预览版本：${data.revision}`, String(data.next), "\n可复制给当前 Coding Agent：", String(data.agentInstructions));
    return lines.join("\n");
  }
  if (data.activeTasks) {
    const yesNo = (value: unknown): string => value === null ? "无法确认" : value ? "是" : "否";
    lines.push(`已初始化：${yesNo(data.initialized)}`, `登记用户：${data.user ?? "未登记"}`,
      `已配置平台：${data.platforms === null ? "无法确认" : show(data.platforms)}  Hook：${data.hooks === null ? "无法确认" : show(data.hooks)}`,
      `已有规范索引：${yesNo(data.hasSpecIndex)}  待更新模板：${data.templateUpdatesNeeded ?? "未检查"}`,
      `本地状态已被 Git 忽略：${yesNo(data.localIgnored)}`,
      `提交授权：${show(data.policy)}`, `锁：${show(data.locks)}  未完成事务：${show(data.pendingTransactions)}`,
      `活动任务：${rows(data.activeTasks).length}`, ...rows(data.activeTasks).map(taskLine));
  }
  if (data.sessions) lines.push(`本地会话：${rows(data.sessions).length}`, ...rows(data.sessions).map(sessionLine));
  else if (data.actor) lines.push(sessionLine(data));
  else if (data.tasks) {
    lines.push(`任务：${rows(data.tasks).length}`, ...rows(data.tasks).map((task) => taskLine(object(task.meta))));
  } else if (data.sections) {
    if (data.task) lines.push(taskLine(object(data.task)), `版本：${object(data.task).revision}`);
    if (data.candidates) lines.push("候选任务", ...rows(data.candidates).map((item) => `${item.id}  ${item.title}`));
    for (const item of rows(data.sections)) {
      lines.push(`\n${item.path}`);
      if (item.omitted) lines.push(`版本：${item.revision}`);
      if (item.content && /\.jsonl#\d+$/.test(String(item.path))) lines.push(...traceLines(String(item.content)));
      else lines.push(String(item.content ?? item.omitted));
    }
    if (data.gitDiff) {
      const diff = object(data.gitDiff);
      const base = String(diff.baseCommit).slice(0, 8);
      const head = diff.headCommit ? String(diff.headCommit).slice(0, 8) : "无";
      lines.push(`\nCLI 现场 Git 实测（基线 ${base} → 当前工作区，HEAD ${head}，已排除 .pinni/）`);
      const changed = rows(diff.changedFiles);
      const untracked = Array.isArray(diff.untrackedFiles) ? diff.untrackedFiles.map(String) : [];
      if (!changed.length && !untracked.length) lines.push("相对基线无业务文件改动。");
      for (const file of changed) {
        const stat = file.added === null ? "binary" : `+${file.added}/-${file.deleted}`;
        lines.push(`  - ${stat}  ${file.path}`);
      }
      for (const file of untracked) lines.push(`  - [未跟踪]  ${file}`);
      if (diff.truncated) lines.push("受文件数或上下文预算限制，改动列表已截断。");
    }
  } else if (data.archived) {
    lines.push(`已归档 ${data.id}：${data.from} -> ${data.to}`);
  } else if (data.meta || data.task) {
    const task = data.meta ? data : object(data.task);
    lines.push(taskLine(object(task.meta)), `版本：${task.revision}`);
    if (data.session) lines.push(`会话：${sessionLine(object(data.session))}`);
    if (task.prd !== undefined) lines.push(String(task.prd));
    if (task.plan) lines.push(String(task.plan));
  } else if (data.event) {
    const event = data.event as TraceEvent;
    if (event.type === "handoff") lines.push(handoffText(event).trimEnd(), `交接文件：${handoffPath(event)}`);
    else lines.push(`已记录 ${event.task} / ${event.type}：${event.summary}`, `版本：${event.revision}`);
    lines.push(`Git：${show(data.git)}`);
  } else if (data.results) {
    const reasons: Record<string, string> = { missing: "文档不存在", out_of_range: "行范围已失效", modified: "引用内容已修改" };
    if (data.query) lines.push(`检索“${data.query}”：扫描 ${data.scanned} 篇，返回 ${rows(data.results).length} 条`);
    if (!rows(data.results).length) lines.push("没有找到匹配的资料。");
    for (const item of rows(data.results)) {
      lines.push(`\n${item.heading ? `${item.heading} · ` : ""}${item.ref}`);
      if (item.stale) lines.push(`引用已过期（${reasons[String(item.reason)]}）。`);
      if (item.superseded) {
        lines.push(item.superseded_by
          ? `原文档已废弃，请查阅后继文档：${item.superseded_by}`
          : "原文档已废弃，未找到可用的后继文档。");
      }
      if (item.stale) lines.push("请用 pinni recall 重新检索，获取最新引用。");
      else lines.push(String(item.content));
      if (item.truncated) lines.push("仅展示部分正文。");
    }
    if (data.incomplete) lines.push("检索结果或后继信息可能不完整，请查看提示。");
  } else if (data.changed || data.changes) {
    lines.push(data.changed ? `已更新：${show(data.changed)}` : `预览：${show(rows(data.changes).map((item) => item.path))}`);
    if (data.applied) lines.push(`迁移完成，事务：${data.transaction}。运行 pinni status --text 检查项目。`);
    if (data.user) lines.push(`登记用户：${data.user}`);
    for (const conflict of (data.conflicts ?? []) as string[]) lines.push(`冲突：${conflict}`);
  } else if ("policy" in data) lines.push(`提交授权：${show(data.policy)}`);
  else if (data.revoked) lines.push("本地提交授权已撤销。");
  else if (data.platforms) lines.push(`可用平台：${rows(data.platforms).map((item) => item.id).join("、")}`);
  else if (data.state) lines.push(`事务 ${data.id}：${data.state}`);
  else lines.push(`计划：${data.plan}\n目标：${data.goal}`);
  if (data.sessionSource) {
    const sources: Record<string, string> = { new: "新建", explicit: "显式指定", native: "宿主映射", "task-bound": "任务自动续用" };
    lines.push(`会话来源：${sources[String(data.sessionSource)]}`);
  }
  for (const warning of (data.warnings ?? []) as string[]) lines.push(`提示：${warning}`);
  return lines.join("\n");
}
