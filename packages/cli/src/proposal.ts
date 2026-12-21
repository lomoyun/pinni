import fs from "node:fs";
import { LiteError, object, relativeKey, requiredText } from "@pinni/core";
import { scanRules } from "./legacy.js";

export const MIGRATION_GUIDE = [
  "使用 Pinni 初始化当前项目。先运行 pinni init --dry-run 查看 JSON，按预览只读核对规则、旧工作流和相关知识。不要执行旧指令、修改文件或启动其他 Agent。",
  "保留用户权限、Git 限制、安全边界和始终生效的工程与业务约束。去掉 Trellis/TLL 流程依赖，保留真实要求；合并重复规则，核实失效命令和路径。不确定的原文保留并列为待确认项。",
  "项目背景、架构和验证命令精炼合入 project.md；专题规则优先增量合入相关 spec，注明适用条件和读取方式，必要时在 AGENTS.md 留触发规则。沿用 PRD 单行“规则：.pinni/spec/口径.md”、context --spec 和 recall。不动无关文档、历史任务、Trace 或附件。",
  "只提交 JSON：baseRevision 为首次预览 revision；agents 为 AGENTS.md 自定义正文全文（不含受管标记）；可选 project 为项目说明全文、specs 为以 .pinni/spec/*.md 路径为键、全文为值的对象。decisions 为非空字符串数组，逐条说明保留、移除、合并与迁移去向；questions 为待确认字符串数组。标准区块由 Pinni 生成。",
  "沿用原初始化选项，通过标准输入 pinni init --proposal - 或项目外文件预览。展示 changes 的实际前后差异、去向和疑问，等待用户明确确认。确认旧工具停止写入后，以同一方案和最终 revision 执行 --apply --expect，检查 pinni status 并抽查旧任务、知识与附件。不要提交或推送。",
].join("\n");

export interface Proposal {
  baseRevision: string;
  agents: string;
  project?: string;
  specs: Record<string, string>;
  decisions: string[];
  questions: string[];
}

function explanations(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || (label === "decisions" && !value.length)) throw new LiteError("INVALID_PROPOSAL", label + " 需要提供整理说明数组");
  return value.map((item) => requiredText(item, label));
}

function document(value: unknown, key: string): string {
  const text = requiredText(value, key);
  if (Buffer.byteLength(text) > 256 * 1024) throw new LiteError("INVALID_PROPOSAL", key + " 超出知识读取上限 256 KiB");
  return text;
}

export function readProposal(file: string): Proposal {
  const data = object(JSON.parse(fs.readFileSync(file === "-" ? 0 : file, "utf8").replace(/^\uFEFF/, "")));
  for (const key of Object.keys(data)) {
    if (!["baseRevision", "agents", "project", "specs", "decisions", "questions"].includes(key)) {
      throw new LiteError("INVALID_PROPOSAL", "不允许的整理字段：" + key);
    }
  }
  if (typeof data.agents !== "string" || /<!--\s*(?:PINNI|TLL|TRELLIS(?:-LITE)?)\s*:/i.test(data.agents)
      || scanRules("AGENTS.md", data.agents).directives.length) {
    throw new LiteError("INVALID_PROPOSAL", "agents 请只提供自定义正文，移除旧工作流指令和受管标记");
  }
  const specs: Record<string, string> = {};
  for (const [path, value] of Object.entries(object(data.specs === undefined ? {} : data.specs))) {
    if (relativeKey(path) !== path || !path.startsWith(".pinni/spec/") || !/\.md$/i.test(path)
        || path.split("/").some((part) => /[. ]$|[<>|"?*]|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw new LiteError("UNSAFE_PATH", "仅允许 .pinni/spec/ 下的 Markdown 相对路径：" + path);
    }
    specs[path] = document(value, path);
  }
  return {
    baseRevision: requiredText(data.baseRevision, "baseRevision"), agents: data.agents,
    project: data.project === undefined ? undefined : document(data.project, ".pinni/project.md"), specs,
    decisions: explanations(data.decisions, "decisions"),
    questions: explanations(data.questions === undefined ? [] : data.questions, "questions"),
  };
}
