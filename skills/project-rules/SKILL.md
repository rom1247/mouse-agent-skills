---
name: project-rules
description: 初始化、检查、迁移或升级 Java 服务供 Codex、ZCode 与 Claude Code 共用的 AGENTS.md 和 .agents/rules，保护已有项目规则，逐项确认冲突、合并和删除。适用于统一开发规范、排查规则失效、从 CLAUDE.md 迁移、精简规则入口等任务。
license: MIT
metadata:
  version: "1.0.0"
---

# 项目开发规则

Node.js 22.20+，零依赖。用当前技能绝对目录替换 S，仅管理根 AGENTS.md、.agents/rules 的指定文件和 .agents/project-rules.json。旧 Claude 文件只在明确迁移并逐项确认删除时移除。不编辑全局配置、源码、OpenSpec 配置或其他技能。用户只要求调查时仅运行 detect、plan、verify。

## 1. 盘点

```sh
node "S/scripts/rules.mjs" detect "<项目>"
node "S/scripts/rules.mjs" plan "<项目>"
```

使用 Git 状态核对未提交修改。核查 facts、warnings、legacy、existing、changes、errors。脚本静态探测根构建文件、Wrapper 配置、src 下 Java 分层和测试 import。目标版本不一定是运行时版本。父 POM、子模块、混合构建、项目私有依赖和业务策略需核实，缺乏证据时列为待确认，不能猜。非 Java 项目跳过。

阅读现有入口、所有规则正文和 paths、openspec/config.yaml 及项目文档。检查根目录以上的 CLAUDE.md、CLAUDE.local.md、嵌套或覆盖入口与 Git 忽略情况。按实际任务和路径列出所有适用规则，保留多重匹配。将旧文件独有的约束逐条映射到目标文件，包含构建、隔离、权限、业务例外、示例和验证要求。自动生成的模板只提供起点，脚本无法判断语义等价。

## 2. 用户决策

仅在全新无冲突、技术事实清楚且不会改变已有约束时直接新增。即使是 add，也要先复核与已有工作流、项目约束是否冲突。任何不确定项都先询问。不要默认迁移或删除已有入口。明确告知保留 CLAUDE.md 可能使 Claude 优先读旧入口。

- 优先用宿主的可点选提问工具。Codex 用 request_user_input 或 request_user_input_async，Claude Code、ZCode 用 AskUserQuestion。交互宿主无工具时列编号选项。不能让用户写 JSON。
- 每个更新、冲突、恢复、改名、移动、范围变化都展示原文、新文和影响，选「保留项目规则」「采用新版」「合并后确认」「暂时跳过」。多个普通项可只对已展示的项目批量决定。安全、权限、事务、测试隔离、项目定制覆盖和删除必须单列。跳过或未答时不代选，保留为 pending。关联入口和细则成组写入，仍有 pending 不执行该组。
- legacy 表示旧文件待核对，绝不表示已完成迁移。仅在用户要求迁移、核对目标覆盖且确认客户端兼容后，逐文件询问「保留原文件」「删除该文件」。删除不走批量操作。未提交改动单独指出。
- 将决定写入工作区外临时 JSON。projectRules 数组每项从 changes 复制 id、currentHash、proposedHash，附 choice。keep 保持现状，replace 采用新版，delete 仅适用于 legacy/remove。合并用 merge 加 text（完整最终文件）。第一次 plan 返回 confirm-merge 和 mergeHash，向用户展示 merged，点选「采用合并稿」「继续调整」「保留原文」。只有明确采用才能将 mergeHash 放回决定。改稿重新预览。过期或未知决定全部重新核对。
- 已确认保留或合并后，双方不变不重复问。仅同一组当前文件与目标文件指纹有效。不同操作之间不要复用决策文件。

## 3. 执行和验收

```sh
node "S/scripts/rules.mjs" plan "<项目>" --decisions "<临时文件>"
node "S/scripts/rules.mjs" apply "<项目>" --decisions "<临时文件>"
node "S/scripts/rules.mjs" verify "<项目>"
```

无决定省略 --decisions。最终 plan 必须 READY、无错误且逐项与决定一致。未决、取消、预选、无人值守都不能代替授权。遇到未解决的断链或容量问题先调整合并稿。清理临时文件。报告 written、retained、容量与未决问题。保护项目约束优先，保留旧入口时不得宣称已统一。

入口目标 8–12 KiB 以内，16/24 KiB 提醒，超过 32 KiB 阻止写入。核对 Codex 累计预算及 ZCode 工作区根。Claude Code 旧版本、禁用 AGENTS.md 或存在更高优先入口时保留兼容入口。新会话分别检查三端的根规则、仓储多重命中和测试前隔离要求。verify 仅做静态检查，不能代替客户端验收。
