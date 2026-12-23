# mouse-agent-skills

这套简体中文技能面向 Codex、Claude Code 和 ZCode，帮助团队用 [OpenSpec](https://github.com/Fission-AI/OpenSpec) 记录决策、生成分级设计、核对规格，并在独立 Git 工作树中实施和验证变更。

## 快速开始

准备 Node.js 22.20+、npm 和 Git。在目标项目根目录执行以下命令，按提示选择要使用的客户端和技能。示例使用用户级安装，所有项目共享。

```sh
npm install -g @fission-ai/openspec
npx skills add rom1247/mouse-agent-skills -g
```

在同一目录按客户端选择一条命令安装 OpenSpec 官方技能。本仓库按 OpenSpec CLI 2.2.0 的行为编写。

| 客户端 | 官方技能初始化命令 |
| --- | --- |
| Codex | `openspec init --scope global --tools codex` |
| Claude Code | `openspec init --scope global --tools claude` |
| ZCode | `openspec init --scope global --tools zcode` |

多个客户端可以共用一次初始化，例如 `--tools "codex,claude,zcode"`。保留双引号，避免 PowerShell 拆分逗号列表。

新开会话，输入「初始化 openspec」，按提示确认项目配置。讨论完成后，用实际变更名替换 `sample`，在对话中输入 `$openspec-pre-apply sample`。技能会准备并核对规格，停在实施前。

## 跨平台支持

支持 Windows、macOS 和 Linux，统一处理跨平台命令和路径。安装、更新和卸载使用 `skills` CLI。以下示例适用于 PowerShell、Bash 和 Zsh。macOS 尚未完成端到端实机验证。

| 场景 | 命令和路径处理 |
| --- | --- |
| 调用 OpenSpec | Bootstrap 和 Pipeline 在 Windows 上处理 npm 启动脚本，在 macOS 和 Linux 上直接调用 `openspec`。 |
| 指定文件路径 | 脚本使用系统路径库解析路径。示例用 `.` 表示当前目录，用 `"$HOME/…"` 表示用户目录下的路径。保留双引号以兼容含空格的目录。 |
| 定位技能 | 下文以 `$HOME/.agents/skills` 为例。仅安装到 Claude Code 时可能位于 `$HOME/.claude/skills`。按 CLI 输出替换技能根目录，相关技能应装在同一根目录。 |
| 运行 Python | Maven 流水线在 Windows 上调用 `python`，在 macOS 和 Linux 上调用 `python3`。直接运行 Python 脚本时也按此选择。 |

## 安装选项

使用 `npx skills add rom1247/mouse-agent-skills --list` 查看技能。要为指定客户端安装全部技能，可选用以下命令之一。

```sh
npx skills add rom1247/mouse-agent-skills -g -a codex -y
npx skills add rom1247/mouse-agent-skills -g -a claude-code -y
```

可重复传入 `-a` 选择多个客户端。只装部分技能时，去掉 `-y`，用 `-s 技能名` 指定技能。访问私有仓库需先配置 GitHub 鉴权。只在当前项目使用时，省略 `-g`，并把官方技能的 `--scope global` 改为 `--scope project`。

## 更新与卸载

| 操作 | 命令 |
| --- | --- |
| 更新指定技能 | `npx skills update openspec-pipeline -g` |
| 更新所有用户级技能，包括其他来源 | `npx skills update -g` |
| 卸载指定技能 | `npx skills remove openspec-pipeline -g` |

仓库新增技能后，重新运行安装命令并选中新技能。安装或更新后新开会话，Claude Code 也可执行 `/reload-skills`。

## 技能一览

| 技能 | 作用 | 典型触发语 |
| --- | --- | --- |
| [`maven-mirror-switch`](skills/maven-mirror-switch/SKILL.md) | 检查 Maven 配置和镜像路由，验证离线构建，按需隔离与还原项目设置 | 「检查 Maven 环境」「回家切换 Maven」「恢复公司私服」 |
| [`openspec-bootstrap`](skills/openspec-bootstrap/SKILL.md) | 把 OpenSpec 纪律配置装进项目：探测技术栈（目前只有 Java 后端），生成 `config.yaml`（分级 design 规则、TDD tasks 规则、编辑预检等），分发三级 design 模板。新项目从 `openspec init` 起一次配齐；已有项目按键增量合并，按条确认冲突，可选生成 Docker 开发配置 | 「初始化 openspec」「把这个项目也配上」「配置分级 design」 |
| [`openspec-finalize-explore`](skills/openspec-finalize-explore/SKILL.md) | explore 讨论结束后**收口**：把决策与证据整理成八节 `explore.md`（拍板表、调研事实库等）并判级。只收口，不写 design | 「收口」「保存探索结果」 |
| [`openspec-ff-plan`](skills/openspec-ff-plan/SKILL.md) | **一站式规划**：收口后在同一会话接着落 proposal / design / specs / tasks，design 按判级套对应模板 | 「收口并落产物」「一站式出方案」 |
| [`openspec-review-artifacts`](skills/openspec-review-artifacts/SKILL.md) | **上游对账**（只读）：逐条检查 explore 拍板 → design → specs → tasks 三条传递链，列出断裂清单 | 「审查 openspec」「检查变更产物」 |
| [`openspec-pre-apply`](skills/openspec-pre-apply/SKILL.md) | **实施前文档**：生成或补齐规格，严格校验、对账、限轮修复后停止 | 「先出文档并对账，不实施」「跑到 apply 前」 |
| [`openspec-pipeline`](skills/openspec-pipeline/SKILL.md) | **端到端自动流水线**：worktree 隔离 → 收口对账 → 按业务连续实施 → 回归门禁 → 双审查员 → 安全合回主分支 → 交付报告。不自动 archive | 「跑 pipeline」「隔离跑完并合回主分支」 |
| [`test-environment`](skills/test-environment/SKILL.md) | 探测中间件，为 Spring Boot 项目配置隔离的 MySQL 或 Redis 测试环境 | 「检查项目测试环境」 |
| [`project-rules`](skills/project-rules/SKILL.md) | 管理 Java 服务的公共 AGENTS.md 和专项规则，逐项确认旧规则迁移 | 「统一三端规则」「升级 Java 项目规范」 |

已讨论并拍板后，运行 `$openspec-pre-apply <name>` 默认在独立工作树准备规格、严格校验并完成对账，停在实施前。需要 2.0 的原地行为时使用 `$openspec-pre-apply <name> --in-place`。只需生成产物可用 `openspec-ff-plan`。需要流水线的显式人工确认点，使用 `$openspec-pipeline <name> --pause-after-spec`。参见[历史用量分析](docs/pre-apply-evaluation.md)。

文档对账通过后会写入本地 `workflow-state.json`，不要提交该文件。随后运行 `$openspec-pipeline <name>`，原生流水线建树核验后直接进入实施。文档变化会重新对账，产物缺失会先补缺。仅提交内容相同的目标文档可复用审查。未提交的原件会保留，并阻止自动合回。外部 store 和独立 CLI 不支持此断点。详见[交接协议](skills/openspec-pipeline/references/zcode-desktop.md#文档断点交接)。

贯穿全局的三条约定：

- **拍板是权威快照**。`explore.md` 里的拍板结论，design 不得推翻，被否决的路线不得复活。`openspec-review-artifacts` 按这条对账，`openspec-pipeline` 用它过滤审查误报。
- **design 分级**。收口时判小 / 中 / 大，design 按级别套 `design-small.md`、`design-medium.md`、`design-large.md`。
- **自动化不越过人**。`openspec-pipeline` 所有完整流程默认在门禁通过时本地安全快进，`--no-merge` 保留成果。业务拍板和当前变更归档留给人，已完成且确有依赖的前置变更按规则处理。需要时加 `--pause-after-spec`，在规格阶段后停下来等确认。

## 它们如何配合

```text
项目级（每个项目做一次）
  新项目 / 已有项目 → openspec-bootstrap（探测技术栈；新项目直接写入，已有项目按键增量合并）
                      写入 openspec/config.yaml 和 openspec/templates/design-{small,medium,large}.md

change 级（每个需求走一遍）
  explore 讨论
      ↓
  ① 收口    openspec-finalize-explore  → explore.md（八节证据 + 判级：小 / 中 / 大）
      ↓
  ② 落产物  openspec-ff-change（官方） → proposal / design / specs / tasks
      ↓
  ③ 对账    openspec-review-artifacts  → explore 拍板 → design → specs → tasks，逐链查断裂（按需）
      ↓
  ④ 实施    openspec-apply-change（官方）
      ↓
  ⑤ 验证    openspec-verify-change（官方）
      ↓
  openspec archive（人工执行）

  openspec-ff-plan  = ① + ②，在同一个会话里连着跑
  openspec-pre-apply = ① + ② + 严格校验 + ③，最多修复两轮，停在 ④ 前
  openspec-pipeline = 完整流程包含 ① 至 ⑤、回归、双审查和报告。
                      ZCode 桌面从规划开始隔离，闲时前台串行，所有完整流程默认安全合回
```

| 场景 | 需要同时可见的技能 |
| --- | --- |
| `openspec-ff-plan` | `openspec-finalize-explore`（本仓库）、`openspec-ff-change`（官方） |
| `openspec-pre-apply` | `openspec-ff-plan` 及其依赖、`openspec-review-artifacts`，隔离准备和自动续接需 `openspec-pipeline` 4.1+ 的脚本 |
| `openspec-pipeline` | `openspec-ff-plan`、`openspec-review-artifacts`（本仓库）；`openspec-apply-change`、`openspec-verify-change`（官方）；Claude Code 内置的 `code-review`，没有时改用自带的 `references/bug-review-prompt.md` |
| design 分级 | 不靠技能，靠**项目里**跑过 `openspec-bootstrap`。没跑过的话，design 退回 CLI 默认骨架 |

## 配置项目工作流

Bootstrap 2.3 保留原有 Pipeline 入口。Java 项目建议在同级安装 project-rules，联动时使用 `--project-rules`，已有规则即使未被手工修改也需确认更新。未启用开关时旧 CLI 仍自动更新未改写的托管内容。详见[升级方案](docs/project-rules-upgrade.md)。

```sh
node skills/openspec-bootstrap/scripts/bootstrap.mjs plan . --project-rules
node skills/project-rules/scripts/rules.mjs plan .
```

第一条预览完整初始化，第二条只预览项目指令。将最后的项目目录参数 `.` 换成 Java 服务根目录。现有项目按[决策流程](skills/project-rules/SKILL.md)处理，先保留独有要求，再确认迁移。将 AGENTS.md、.agents/rules 和 .agents/project-rules.json 一起提交。禁用 Claude 的 AGENTS.md 支持或仍有旧入口时，需单独核对加载结果。

技能是用户级的，但生成 design 时读的是**项目里** `openspec/config.yaml` 的 rules。所以每个要用这套流程的项目，还要做一次项目级配置。在项目里开一个会话，说「初始化 openspec」或「把这个项目也配上」，会触发 `openspec-bootstrap`。它按项目状态决定怎么做：

| 项目状态 | 行为 | 默认 profile |
| --- | --- | --- |
| 没有 `openspec/`，或只有 init 默认配置 | 跑 `openspec init`，写入完整配置和模板 | `full` |
| `config.yaml` 已有自定义内容 | 按键增量合并，不动已有条目 | `standard` |

- **技术栈**：自动探测 Java 后端，判断不了会问你，也可以直接说。没有对应技术栈包的项目（Python、Go、前端等）只装基础集；界面类项目（网页、小程序、App）说一句「按走查验收」，tasks 规则就不按严格 TDD 规划。
- **栈内差异**：Java 项目用到 JPA、Lombok 与否，按构建文件里有没有声明来定，用到才写对应的核对条款。
- **选装模块**：领域事件完整性。默认不装，提一句就会加上。
- **重复执行**：幂等。技能升级后重跑，项目没改过的条目会更新，项目改过的按条询问保留、替换或合并。双方内容未变化时记住选择。
- **开发环境**：与 test-environment 1.3 同级安装时，可选生成 `docker/docker-compose.yml` 和配套文件。开发依赖不会自动加入测试清单。详见[联合升级方案](docs/openspec-bootstrap-test-environment-design.md)。
- **选择落盘**：`openspec/bootstrap.json` 记录技术栈、profile、模块和条目指纹，随项目提交。

在项目根目录验证配置时，把 `sample` 换成已有的变更名。

```sh
node "$HOME/.agents/skills/openspec-bootstrap/scripts/bootstrap.mjs" verify . --change sample
```

`ok` 为 true，说明 OpenSpec 实际下发的规则与计划一致。

## 验证与排查

- **技能未加载**。在 Codex 或 ZCode 新会话中输入 `$`，在 Claude Code 中输入 `/openspec-`。若找不到 `openspec-bootstrap`，检查安装时选择的客户端和作用域。
- **缺少官方技能**。如果找不到 `openspec-ff-change`、`openspec-apply-change` 或 `openspec-verify-change`，用 `openspec config profile` 选择对应流程，再按[快速开始](#快速开始)更新官方技能。
- **设计未分级**。确认当前项目已运行 `openspec-bootstrap`，再用上面的命令验证配置。

## Codex 运行示例

| 场景 | 在 Codex 对话中输入 |
| --- | --- |
| 隔离准备规格并对账 | `$openspec-pre-apply sample` |
| 当前工作区准备规格并对账 | `$openspec-pre-apply sample --in-place` |
| 原生子代理执行并保留现场 | `$openspec-pipeline sample --mode normal --no-merge` |
| 独立 CLI 只生成计划 | `$openspec-pipeline sample --runner codex --no-merge 仅准备，不启动` |
| 独立 CLI 执行并保留现场 | `$openspec-pipeline sample --runner codex --no-merge` |

原生执行依赖可用的独立子代理。独立执行需要已配置的 Codex CLI，支持 [codex exec 的 JSONL 输出](https://developers.openai.com/codex/noninteractive/) 和本仓库的[沙箱及子代理参数](skills/openspec-pipeline/references/local-runner.md)。两种模式分别使用 JSON 和 SQLite 断点，不能互换。省略 `--no-merge` 的新完整计划默认通过门禁后快进合回。

## ZCode 桌面版普通任务和闲时任务

同一个 `openspec-pipeline` 技能共用规格、批次、测试、双审查与 `workflow-state.json`。将下面的 `sample` 换成变更名。建议先在普通会话把关键决策收口到 `explore.md`。

| 在哪里发起 | 任务指令 | 运行与交付 |
| --- | --- | --- |
| 普通对话 | `$openspec-pipeline sample --mode normal` | 原生子智能体，可并行审查。新任务默认安全合回 |
| 客户端创建闲时任务 | `$openspec-pipeline sample --mode idle` | 前台串行，按批保存进度。双审查通过后尝试安全合回 |
| 普通对话查看进度 | `$openspec-pipeline sample --mode normal 只查看进度` | 只读，不触发执行 |
| 普通对话接手闲时任务 | `$openspec-pipeline sample --mode normal --deliver` | 复核断点和交付条件，符合条件才提交并快进合回。仅显式接手旧保留策略需要 --deliver |

参数是给技能的指令。只有通过 ZCode 的闲时入口提交才能使用闲时队列。保持客户端运行、电脑唤醒，避免同一变更并发执行。超时后新建闲时任务，使用相同项目、变更名和指令。任务会先核查中断的操作和文件变化。闲时不会自动重排，主动追加消息按普通会话计费。详见 [桌面运行与续跑规则](skills/openspec-pipeline/references/zcode-desktop.md) 和 [ZCode 闲时任务](https://zcode.z.ai/cn/docs/idle-time-tasks)。

[ZCode 支持的技能目录](https://zcode.z.ai/cn/docs/skill) 包括 `~/.zcode/skills/` 和 `.agents/skills`。新开会话检查是否有同名旧副本遮蔽新版。

## Maven 项目

将 `maven-mirror-switch` 2.0 和 `openspec-pipeline` 4.7 RC 安装在同一技能根目录。系统 Maven 3.9.x 与 Python 3.9+，按项目设置 JDK。用 `$maven-mirror-switch status` 查看配置，`doctor` 检查示例路由和 Nexus。手动 `home` 默认离线，`restore` 只撤销未被改动的托管配置。[原生 Stage 0](skills/openspec-pipeline/references/maven.md) 先验证离线编译，后续批次复用环境并保存测试回执。自动运行不修改全局设置或 IDE。

## 独立 CLI、主会话进度卡片和看板

[独立调度器](skills/openspec-pipeline/references/local-runner.md) 支持 Codex、Claude Code 和 ZCode 普通 CLI。用 Node.js 22.20+ 内置 SQLite 保存断点，无需额外安装数据库。启动后可释放主会话。完整计划从已提交的 `explore.md` 和授权任务表开始，自动建 worktree、补规格、严格校验、对账、逐任务执行和验收、全量回归、双审查、限轮修复与复验，最后出具报告。完整计划默认 `delivery: "ff-only"`，通过仓库交付锁提交并快进合回；`review` 保留现场。旧计划没有 `pipeline` 字段，仍只执行逐任务验收。

在目标仓库主目录执行。先按[完整计划示例和测试回执协议](skills/openspec-pipeline/references/local-runner.md#操作指南)准备项目外的计划文件。以下示例假设计划保存在用户目录的 `plans/sample.json` 中。启动后查看返回结果中的 `progress.card`。

```sh
node "$HOME/.agents/skills/openspec-pipeline/scripts/runner.mjs" launch "$HOME/plans/sample.json" --detach
```

**v3.1 主会话卡片**。在主会话说“用独立 CLI 跑 sample，每 10 分钟汇总进度，遇到阻塞或完成时通知我”。新计划在顶层设置 `"progress": {"enabled": true, "intervalMinutes": 10, "target": "auto"}`。启动时展示首卡，后续追加 Markdown 更新，默认跳过没有变化的汇总。旧计划无需改动，仍可用 card 查询。PowerShell 示例的最后一行用于以后手动刷新。

| 发起会话 | 推荐配置 | 更新方式 |
| --- | --- | --- |
| Orca 原生聊天 | `orca` 或 `auto` | 调度器向原聊天排队发消息 |
| Codex | `codex` | 在发起会话按需读取本地进度卡片，无自动推送 |
| Claude Code | `claude` | 主会话用 Monitor 监听变化，或用 /loop 定时查询 |
| ZCode 普通任务 | `zcode` | 会话内定时任务合并读取最新进度 |
| 只需本机记录 | `local` | 手动查询或使用独立看板 |

按[主会话接入说明](skills/openspec-pipeline/references/progress.md)启用对应方式。Claude Code 和 ZCode 需要宿主的监听或定时能力。自动消息与定时回合可能消耗模型额度。原生 ZCode 闲时流程仍使用桌面断点。

**可选 Web 看板**。运行 `node "$HOME/.agents/skills/openspec-pipeline/scripts/dashboard.mjs"`，打开终端打印的本机网址。看板每 3 秒读取各个 worktree 的独立 CLI 记录，支持按状态筛选、查看验收明细、阶段、停止原因、模型用量和可选桌面通知。可重复指定 `--repo <仓库路径>` 汇总多个项目；改用 `--json` 可在主会话一次查询。看板只读，不读取桌面模式的 JSON 断点，也不调用模型。关闭看板不会停止独立调度器。

## Pipeline 4.7 RC

[4.7 候选版验证与限制](docs/openspec-pipeline-4.7-validation.md) · [4.7 升级方案](docs/openspec-pipeline-4.7-design.md) · [4.6 行为预填、统计和 Redis 验证](docs/openspec-pipeline-4.6-validation.md) · [4.5 首轮方案与实测](docs/openspec-pipeline-4.5-design.md)。

将 Bootstrap 2.3、Pipeline 4.7 RC 和 [test-environment 1.3](skills/test-environment/SKILL.md) 安装到同一技能根目录。Bootstrap 的 `plan` 只探测中间件并列出拟修改的文件。`apply` 会为兼容的 Spring Boot 项目适配测试基类并生成 `test-environment.json`。**这一步不会安装 Docker、拉取镜像或启动容器。** `READY` 仅表示项目配置已就绪。

原生 Pipeline 首次运行已登记的定向 Maven 测试时，才会按需通过 Docker Compose 启动 MySQL 或 Redis。请提前准备本地 Docker、Compose 和所需的 `mysql:8` 或 `redis:7-alpine` 镜像。

已有项目也可独立运行 `node skills/test-environment/scripts/project.mjs plan <项目目录>`，确认范围后用 apply，再用 verify 检查。

新建的原生工作树支持[合回后自动归档和回收](skills/openspec-pipeline/references/zcode-desktop.md#44-原生工作树回收)。从 Git 主区执行 `node S/finalize.mjs audit` 只读盘点。合回后保留开发树用 `--keep-worktree`。旧任务、外部树和独立 CLI 不自动删除。

### 4.3 编码与验证

[编码与验证方案](docs/openspec-pipeline-4.3-design.md) · [实测与限制](docs/openspec-pipeline-4.3-validation.md)。原生 Maven 支持按行为合跑、逐方法核对参数行数及影响分析。项目启用任务级容器时需同目录安装 [test-environment](skills/test-environment/SKILL.md)，最终仍跑独立全量。

推荐先运行 `$openspec-pre-apply sample`，随后用 `$openspec-pipeline sample` 接力。ZCode 闲时队列使用 `$openspec-pipeline sample --mode idle`。主区若有未提交修改，预检列出重叠和其他阻塞，保留原件。阶段达标与合回状态分别展示。Maven 原生任务使用精简回执和失败诊断。公共条件、按提交复用的符号索引及连续派发见[4.2 升级方案](docs/openspec-pipeline-4.2-design.md)和[操作协议](skills/openspec-pipeline/references/context.md)。

原生执行采用**一次派发、多个检查点**。项目设计模板、实施复杂度和验证风险分别判定。配套的 `openspec-finalize-explore`、`openspec-ff-plan`、`openspec-review-artifacts` 均为 2.0，`openspec-pre-apply` 为 2.2。除默认准备位置改变外沿用原有命令，3.x 已审文档、已验批号和进行中断点不重建。

- 共享代码、调用链和测试夹具由同一代理连续修改。一个开发任务可覆盖多个验收场景。项目要求每红一例时，保留逐例红绿重构，减少上下文切换。安全、并发、事务、迁移继续独立复验。
- [原生检查点](skills/openspec-pipeline/references/context.md)用 `begin` 记录派发，`note` 保存可恢复的阶段证据，主代理复核后用 `checkpoint` 收口。`facts` 从实际 Git 和回执读取交付阻塞、暂存数量与构建成本。`maven-check` 只提供复用候选。
- **评测口径** 规格已确认、构建可离线、跨层但规则清晰的中型变更，以同基线、同模型、同验收场景从启动到可合并的活动时间为准。约 90 分钟优秀、120 分钟合理。合并跨票据的实际执行区间，外部等待和交付阻塞另列。记录派发数、构建次数与耗时、未覆盖风险、回归、缺陷和合回结果。未过质量门禁不算达标。目标未经实跑验证，不作为超时或降级依据。

默认原生执行。仅在普通会话手动指定 `$openspec-pipeline sample --runner claude`、`--runner codex`、`--runner zcode` 或 `--runner auto` 才选独立调度。只生成实验计划可附加「仅准备，不启动」。[自动准备计划](skills/openspec-pipeline/references/local-runner.md#手动选择入口)支持单模块 Maven 测试回执。独立 CLI 使用普通额度。

- [自主决策与环境](skills/openspec-pipeline/references/autonomy.md)及[项目索引与测试证据](skills/openspec-pipeline/references/context.md)
- [普通任务额度恢复及可选 Orca Hook](skills/openspec-pipeline/references/recovery.md)。无可靠唤醒能力时仅保存断点。
- 闲时记录耗时，不启用窗口预算。原生交付和 CLI 共用仓库交付锁，主目录不干净或无法快进时保留现场，不推送。

## 目录结构

```text
skills/
├── maven-mirror-switch/
├── test-environment/
├── project-rules/                        # Java 服务项目指令和迁移决策
├── openspec-bootstrap/
│   ├── SKILL.md                          # 只有流程和参数说明
│   ├── assets/
│   │   ├── base/                         # 基础集：context.json 与 rules.json，每条带 key
│   │   ├── stacks/                       # 技术栈包：目前只有 java.json
│   │   ├── modules/                      # 选装模块：domain-events
│   │   └── templates/                    # 三级 design 模板，占位符默认值在 vars.json
│   ├── scripts/bootstrap.mjs             # detect / plan / apply / verify
│   └── evals/evals.json                  # 技能的评测用例
├── openspec-finalize-explore/SKILL.md
├── openspec-ff-plan/SKILL.md
├── openspec-pre-apply/
│   ├── SKILL.md
│   └── agents/openai.yaml                # Codex 界面信息
├── openspec-review-artifacts/SKILL.md
└── openspec-pipeline/
    ├── SKILL.md
    ├── scripts/                         # 调度、阶段、交付、回执、工作区校验、桌面预检与看板服务
    ├── assets/                          # 本机看板 HTML、CSS、JavaScript
    ├── references/zcode-desktop.md       # 桌面普通和闲时任务、断点及交付
    ├── references/local-runner.md        # 本地调度设计、操作与验收契约
    ├── references/progress.md            # 主会话 Markdown 卡片和通知接入
    └── references/bug-review-prompt.md   # 没有内置 code-review 时，审查员 B 用的提示词
tests/
├── maven-mirror-switch/
├── test-environment/
├── fixtures/                             # OpenSpec CLI 默认配置样本
├── project-rules/rules.test.mjs
├── openspec-bootstrap/bootstrap.test.mjs
└── openspec-pipeline/                    # 桌面预检、CLI、全流程与看板测试
```

新增技能时，在 `skills/<技能名>/` 下放 `SKILL.md`（frontmatter 至少写 `name` 和 `description`）和附属文件。提交推送后，各机器按「更新」一节同步。

## 开发与测试

在仓库根目录运行 Node.js 测试。验证 Maven 配置保护、切换回滚和限次恢复时，Windows 使用 `python -B tests/maven-mirror-switch/test_maven.py`，macOS 和 Linux 使用 `python3 -B tests/maven-mirror-switch/test_maven.py`。

```bash
node --test
```

`tests/openspec-pipeline/full.test.mjs` 使用真实 Git、OpenSpec CLI 和模拟模型，在临时仓库验证完整调度、暂停恢复、限轮修复与快进合回。`tests/openspec-pipeline/progress.test.mjs` 使用模拟时钟和会话验证卡片、通知策略、目标绑定和增量读取。看板测试使用临时 SQLite 和本机 HTTP，不访问外部模型。

`openspec-bootstrap` 的测试覆盖技术栈探测、配置写入与合并、规则和模板更新、结果校验，以及不同技术栈、档位和选装模块下的规则组合。本机装了 OpenSpec CLI 时，会额外用真实 CLI 读回校验；没装则跳过这一项。需要 Node.js 22.20+。

用 `node --test --test-name-pattern Codex tests/openspec-pipeline/codex.test.mjs tests/openspec-pipeline/full.test.mjs` 检查 Codex 计划、JSONL、只读双审和失败回执。

单独验证桌面预检可运行 `node --test tests/openspec-pipeline/desktop.test.mjs`，覆盖跨会话定位、中断核查、文件变化、交付限制和两种断点的隔离。单独验证调度器可运行 `node --test tests/openspec-pipeline/runner.test.mjs`。测试使用临时本地 Git 副本、独立 worktree 和模拟子进程，覆盖 Claude Code 和 ZCode 的普通与流式回执、权限拒绝、互斥、崩溃恢复、限流、验收及增量统计，不调用模型或提交真实闲时任务。

给 `openspec-bootstrap` 加一个技术栈：

1. 先在一个真实项目里手工把 config 打磨到位，跑过几个 change。
2. 把打磨结果分三类：通用的进 `assets/base/`，栈特有的进栈包，项目特有的不进包。
3. 在 `assets/stacks/` 下新增 `<id>.json`，写清探测信号、选项、要追加或覆盖的条款、模板占位符取值。探测信号有三条约定：
   - 这个栈特有的文件（比如某个框架独有的配置文件）标 `"strong": true`。没命中任何 strong 信号的栈分数再高也不直接采用，会先问用户。
   - 能从构建文件看出来的依赖（如 JPA、Lombok）用 `contains` 做内容匹配，不问用户；选项取值可以直接当条款的 `when` 条件，用到才写那一条。
   - 只属于某一个人、跟项目无关的规则（比如个人的计费套餐）不进栈包，放进自己的用户级指令。
4. 跑 `node --test`，再按 SKILL.md 的流程在真实项目上走一遍。
