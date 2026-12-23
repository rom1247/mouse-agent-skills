# Java 服务项目规则升级方案

## 范围和兼容性

目标是三端共用根 AGENTS.md 和 .agents/rules/*.md。根文件保留测试隔离、真实性、构建要求和访问边界。按任务及路径读取所有匹配的细则，不依赖客户端自动扫描。新项目不生成 CLAUDE.md。已有 Claude 入口及 .claude/rules 先盘点再逐项迁移，保留尚未解决的项目约束。

现有 bootstrap 2.2 的 --tools 只负责 init，--modules 用于 OpenSpec 产物，rules 决策只接受单行配置。沿用同级 test-environment 的可选安装方式，新增 --project-rules 和独立 projectRules 决策域。规则状态放在 .agents/project-rules.json，避免 bootstrap 重写 openspec/bootstrap.json 时丢失单独升级记录。沿用 Node 22.20+、零依赖、JSON 和四阶段 CLI。只改项目规则时单独运行 rules.mjs，避免触发测试夹具和 OpenSpec 写入。保留旧 CLI 默认行为。

## 执行顺序

1. 先检查基线测试、技能目录、参数和现有交互约定。已有用户修改保留。新增技能与 bootstrap 同级发布。
2. 从构建文件、Wrapper 配置、测试 import、分层目录探测。区分 JDK 目标与本机安装，持久化允许多选。无法确认的技术项提示复核，不推断历史豁免、重试策略和业务约束。
3. 生成 Java 通用规则、适用技术细则和索引。已有文件展示全文差异，旧入口、范围变化、移除与恢复单独确认。新规则可能与项目冲突时也进入复核。合并须先展示最终稿。只记忆双方指纹一致的明确决定，不允许 --replace 绕过。
4. 校验容量、缺失引用、遗留入口、漂移、决策过期。测试新装、重跑、冲突、合并、删除和拒绝写入。两个业务仓库只运行预览，迁移另行决策。

## 验收

agent 应探测 JDK 21、有效 Wrapper、MongoDB 和 Jupiter。zt 应探测 Java 8、缺失 Wrapper 配置、JPA 和 JUnit 4。保留 agent 的分页、断言、Feign 选择和 zt 的存量风格例外、utest 隔离。新会话分别验证三端读取根文件、仓储与基础设施同时命中、测试前先检查隔离。旧版 Claude 或禁用 AGENTS.md 时保留兼容入口。文件检查不能证明模型一定遵守规则。
