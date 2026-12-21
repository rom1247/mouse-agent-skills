# mouse-agent-skills

围绕 [OpenSpec](https://github.com/Fission-AI/OpenSpec) 沉淀的一组 Agent Skills，把 spec-driven 开发里「讨论收口 → 分级设计 → 一致性对账 → 隔离实施 → 双审查 → 合回主分支」这条链路固化成可复用的技能。适用于 Codex、Claude Code 和 ZCode，技能文本为简体中文。

- **用户级技能**：装一次，所有项目可用。
- **项目侧只带配置**：`openspec/config.yaml` 和 `openspec/templates/`，以及 `openspec-bootstrap` 记录本次选择的 `openspec/bootstrap.json`，随项目提交。

## 技能一览

| 技能 | 作用 | 典型触发语 |
| --- | --- | --- |
| [`maven-mirror-switch`](skills/maven-mirror-switch/SKILL.md) | 检查 Maven 配置和镜像路由，验证离线构建，按需隔离与还原项目设置 | 「检查 Maven 环境」「回家切换 Maven」「恢复公司私服」 |
| [`openspec-bootstrap`](skills/openspec-bootstrap/SKILL.md) | 把 OpenSpec 纪律配置装进项目：探测技术栈（目前只有 Java 后端），生成 `config.yaml`（分级 design 规则、TDD tasks 规则、编辑预检等），分发三级 design 模板。新项目从 `openspec init` 起一次配齐；已有项目按键增量合并，不动项目自己的配置 | 「初始化 openspec」「把这个项目也配上」「配置分级 design」 |
| [`openspec-finalize-explore`](skills/openspec-finalize-explore/SKILL.md) | explore 讨论结束后**收口**：把决策与证据整理成八节 `explore.md`（拍板表、调研事实库等）并判级。只收口，不写 design | 「收口」「保存探索结果」 |
| [`openspec-ff-plan`](skills/openspec-ff-plan/SKILL.md) | **一站式规划**：收口后在同一会话接着落 proposal / design / specs / tasks，design 按判级套对应模板 | 「收口并落产物」「一站式出方案」 |
| [`openspec-review-artifacts`](skills/openspec-review-artifacts/SKILL.md) | **上游对账**（只读）：逐条检查 explore 拍板 → design → specs → tasks 三条传递链，列出断裂清单 | 「审查 openspec」「检查变更产物」 |
| [`openspec-pre-apply`](skills/openspec-pre-apply/SKILL.md) | **实施前文档**：生成或补齐规格，严格校验、对账、限轮修复后停止 | 「先出文档并对账，不实施」「跑到 apply 前」 |
| [`openspec-pipeline`](skills/openspec-pipeline/SKILL.md) | **端到端自动流水线**：worktree 隔离 → 收口对账 → 按业务连续实施 → 回归门禁 → 双审查员 → 安全合回主分支 → 交付报告。不自动 archive | 「跑 pipeline」「隔离跑完并合回主分支」 |

已讨论并拍板后，运行 `$openspec-pre-apply <name>` 默认在独立工作树准备规格、严格校验并完成对账，停在实施前。需要 2.0 的原地行为时使用 `$openspec-pre-apply <name> --in-place`。只需生成产物可用 `openspec-ff-plan`。需要流水线的显式人工确认点，使用 `$openspec-pipeline <name> --pause-after-spec`。参见[历史用量分析](docs/pre-apply-evaluation.md)。

文档对账通过后会写入本地 `workflow-state.json`，不要提交该文件。随后运行 `$openspec-pipeline <name>`，原生流水线建树核验后直接进入实施。文档变化会重新对账，产物缺失会先补缺。仅提交内容相同的目标文档可复用审查。未提交的原件会保留，并阻止自动合回。外部 store 和独立 CLI 不支持此断点。详见[交接协议](skills/openspec-pipeline/references/zcode-desktop.md#文档断点交接)。

贯穿全局的三条约定：

- **拍板是权威快照**。`explore.md` 里的拍板结论，design 不得推翻，被否决的路线不得复活。`openspec-review-artifacts` 按这条对账，`openspec-pipeline` 用它过滤审查误报。
- **design 分级**。收口时判小 / 中 / 大，design 按级别套 `design-small.md`、`design-medium.md`、`design-large.md`。
- **自动化不越过人**。`openspec-pipeline` 所有完整流程默认在门禁通过时本地安全快进，`--no-merge` 保留成果。业务拍板和当前变更归档留给人，已完成且确有依赖的前置变更按规则处理。需要时加 `--pause-after-spec`，在规格阶段后停下来等确认。

## Pipeline 4.6

[4.6 行为预填、统计和 Redis 验证](docs/openspec-pipeline-4.6-validation.md) · [4.5 首轮方案与实测](docs/openspec-pipeline-4.5-design.md)。同根安装 Bootstrap 2.1、Pipeline 4.6、test-environment 1.2。Bootstrap plan 自动探测中间件，apply 为兼容项目初始化测试环境。已有项目也可独立运行 `node skills/test-environment/scripts/project.mjs plan <项目目录>`，确认范围后用 apply，再用 verify 检查。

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

## Codex 安装与运行

在目标项目中运行 `openspec init --scope global --tools codex` 安装官方技能，确认当前 OpenSpec 配置包含 `openspec-ff-change`、`openspec-apply-change` 和 `openspec-verify-change`。缺少时通过 `openspec config profile` 选择对应流程，再更新技能。

将本仓库 `skills/` 下的七个完整目录复制到 `~/.agents/skills/`，或只装到目标项目的 `.agents/skills/`。保留 scripts、assets、references 和 agents 目录。已有同名技能时先比较本地改动。Codex 无需 Claude 的目录链接。新会话中输入 `$` 检查加载情况。参见 [Codex 技能目录和界面元数据](https://developers.openai.com/codex/skills/)。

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

[ZCode 支持的技能目录](https://zcode.z.ai/cn/docs/skill) 包括 `~/.zcode/skills/` 和 `.agents/skills`。安装或更新时复制整个技能目录（含 `scripts/` 和 `references/`），在新会话用 `$` 检查技能及下方依赖，避免同名旧副本遮蔽新版。

## Maven 项目

将 `maven-mirror-switch` 2.0 和 `openspec-pipeline` 4.6 安装在同一技能根目录。系统 Maven 3.9.x 与 Python 3.9+，按项目设置 JDK。用 `$maven-mirror-switch status` 查看配置，`doctor` 检查示例路由和 Nexus。手动 `home` 默认离线，`restore` 只撤销未被改动的托管配置。[原生 Stage 0](skills/openspec-pipeline/references/maven.md) 先验证离线编译，后续批次复用环境并保存测试回执。自动运行不修改全局设置或 IDE。

运行 `python -B tests/maven-mirror-switch/test_maven.py` 验证配置保护、切换回滚和限次恢复。

## 独立 CLI、主会话进度卡片和看板

[独立调度器](skills/openspec-pipeline/references/local-runner.md) 支持 Codex、Claude Code 和 ZCode 普通 CLI。用 Node.js 22.20+ 内置 SQLite 保存断点，无需额外安装数据库。启动后可释放主会话。完整计划从已提交的 `explore.md` 和授权任务表开始，自动建 worktree、补规格、严格校验、对账、逐任务执行和验收、全量回归、双审查、限轮修复与复验，最后出具报告。完整计划默认 `delivery: "ff-only"`，通过仓库交付锁提交并快进合回；`review` 保留现场。旧计划没有 `pipeline` 字段，仍只执行逐任务验收。

在目标仓库主目录执行。先按[完整计划示例和测试回执协议](skills/openspec-pipeline/references/local-runner.md#操作指南)准备项目外的计划文件。保留技能的 `scripts/`、`assets/` 和 `references/` 目录。

```powershell
$scripts = "$HOME/.agents/skills/openspec-pipeline/scripts"
$run = node "$scripts/runner.mjs" launch "D:/plans/sample.json" --detach | ConvertFrom-Json
$run.progress.card
node "$scripts/progress.mjs" card $run.root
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

**可选 Web 看板**。运行 `node "$scripts/dashboard.mjs"`，打开终端打印的本机网址。看板每 3 秒读取各个 worktree 的独立 CLI 记录，支持按状态筛选、查看验收明细、阶段、停止原因、模型用量和可选桌面通知。可重复指定 `--repo <仓库路径>` 汇总多个项目；改用 `--json` 可在主会话一次查询。看板只读，不读取桌面模式的 JSON 断点，也不调用模型。关闭看板不会停止独立调度器。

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

## 环境要求

| 依赖 | 说明 |
| --- | --- |
| OpenSpec CLI | 本套技能按 2.2.0 的命令行行为编写。安装：`npm install -g @fission-ai/openspec` |
| OpenSpec 官方技能集 | `openspec-ff-change`、`openspec-apply-change`、`openspec-verify-change` 等不在本仓库，需要与本仓库的技能同时可见，见下方命令 |
| Git | `openspec-pipeline` 依赖 `git worktree` |
| Node.js | 运行 OpenSpec CLI 和 `npx skills`。`openspec-bootstrap` 的脚本需要 22.20+，与 OpenSpec CLI 的要求一致 |

官方技能集随 `openspec init` 安装，推荐装到用户级：

```bash
openspec init --scope global --tools claude
```

- `--scope global` 把 11 个官方技能装进 `~/.agents/skills/`，并在 `~/.claude/skills/` 建好链接，所有项目可用。只想装进某个项目，就改成 `--scope project`。
- 要同时给多个 agent 装，用引号包住逗号列表：`--tools "claude,zcode"`。在 PowerShell 里不加引号会被拆成多个参数，报 `Invalid tool(s)`。
- 推荐用户级的原因：`openspec-bootstrap` 初始化新项目时，只给当前 agent 装官方技能。有了用户级这份，换一个 agent 也能看到它们。

## 安装

以下两种方式用于 Claude Code。Codex 参见上方「Codex 安装与运行」。

| | 方式一：`skills` CLI | 方式二：手动 |
| --- | --- | --- |
| 适合 | 想一条命令装好、以后一条命令更新 | 仓库私有且本机没配 GitHub 鉴权，或想自己掌控目录 |
| 更新 | `npx skills update -g` | `git pull` 后重跑安装的第 ② 步 |

### 方式一：skills CLI

```bash
npx skills add rom1247/mouse-agent-skills --list                 # 可选：先看有哪些技能
npx skills add rom1247/mouse-agent-skills -g -a claude-code -y
```

| 参数 | 含义 |
| --- | --- |
| `-g` | 装到用户级，所有项目可用 |
| `-a claude-code` | 让 Claude Code 能看到。还要给别的 agent 用，就再加 `-a <agent 名>` |
| `-y` | 跳过确认，安装全部技能。只装其中几个时去掉它，改用 `-s <技能名>`，可重复 |

- 仓库是私有的话，需要本机已配置 GitHub 鉴权，否则用方式二。
- 落盘位置（`skills` CLI 1.11.0 实测）：只给 Claude Code 一个 agent 装时，技能直接复制到 `~/.claude/skills/<技能名>/`。同时装多个 agent 时，装进通用目录 `~/.agents/skills/`，`~/.claude/skills/` 里放的是指向它的链接。
- 想让团队按项目共用：把 `-g` 换成 `-p`，技能装进当前项目。把生成的 `skills-lock.json` 提交后，队友在项目里执行 `npx skills install` 即可还原。

### 方式二：手动

技能实体放在 `~/.agents/skills/<技能名>/`，这是跨 agent 共用的技能仓库。再在 Claude Code 的个人技能目录 `~/.claude/skills/<技能名>` 建一个指回它的链接，因为 Claude Code 只扫后一个目录。Windows 上链接用 Junction，不需要管理员权限。

**Windows（PowerShell）**

```powershell
# ① 克隆仓库，位置随意
$repo = "D:\dev\mouse-agent-skills"
git clone https://github.com/rom1247/mouse-agent-skills.git $repo

# ② 复制进技能仓库，并给 Claude Code 建链接。可重复执行
$store  = "$HOME\.agents\skills"
$claude = "$HOME\.claude\skills"
New-Item -ItemType Directory -Force $store, $claude | Out-Null
Copy-Item "$repo\skills\*" $store -Recurse -Force
Get-ChildItem "$repo\skills" -Directory | ForEach-Object {
    $link = Join-Path $claude $_.Name
    if (-not (Test-Path $link)) {
        New-Item -ItemType Junction -Path $link -Target (Join-Path $store $_.Name) | Out-Null
    }
}
```

**macOS / Linux**

```bash
# ① 克隆仓库，位置随意
repo="$HOME/mouse-agent-skills"
git clone https://github.com/rom1247/mouse-agent-skills.git "$repo"

# ② 复制进技能仓库，并给 Claude Code 建链接。可重复执行
mkdir -p ~/.agents/skills ~/.claude/skills
cp -R "$repo/skills/." ~/.agents/skills/
for d in "$repo"/skills/*/; do
    name=$(basename "$d")
    [ -e "$HOME/.claude/skills/$name" ] || ln -s "$HOME/.agents/skills/$name" "$HOME/.claude/skills/$name"
done
```

走 SSH 的话，把克隆地址换成 `git@github.com:rom1247/mouse-agent-skills.git`。Windows 上请在 PowerShell 里执行，不要用 Git Bash 的 `ln -s`，它生成的链接原生程序看不到。

## 更新

### 方式一：skills CLI

```bash
npx skills update -g                        # 更新全部用户级技能
npx skills update openspec-pipeline -g      # 只更新指定技能，可写多个
```

`npx skills update -g` 会连带更新其他来源的用户级技能。仓库里新增了技能时，重跑安装命令即可，已装的会更新到最新版。

### 方式二：手动

```powershell
git -C "D:\dev\mouse-agent-skills" pull     # 换成你的克隆位置，然后重跑安装的第 ② 步
```

```bash
git -C "$HOME/mouse-agent-skills" pull      # 换成你的克隆位置，然后重跑安装的第 ② 步
```

链接一直指向技能仓库，不用重建。上游删除或改名了技能时，旧目录不会自动清理，需要手动删掉 `~/.agents/skills/<旧技能名>` 和 `~/.claude/skills/<旧技能名>`。

两种方式都一样：技能在会话启动时加载，更新后重启会话或执行 `/reload-skills` 才生效。

## 装完之后：给项目配分级工作流

Bootstrap 2.1 兼容 Pipeline 4.1 至 4.6。按业务结果拆任务，同一代理可连续完成多组验收，保留逐场景覆盖和高风险独立复验。Maven 项目下发受控构建入口。升级时先看 plan，旧名称会标为 previousKey，只有托管且未被改写的旧规则自动升级。自定义旧规则须核对 warnings，已生成的任务保持原样。

技能是用户级的，但生成 design 时读的是**项目里** `openspec/config.yaml` 的 rules。所以每个要用这套流程的项目，还要做一次项目级配置。在项目里开一个会话，说「初始化 openspec」或「把这个项目也配上」，会触发 `openspec-bootstrap`。它按项目状态决定怎么做：

| 项目状态 | 行为 | 默认 profile |
| --- | --- | --- |
| 没有 `openspec/`，或只有 init 默认配置 | 跑 `openspec init`，写入完整配置和模板 | `full` |
| `config.yaml` 已有自定义内容 | 按键增量合并，不动已有条目 | `standard` |

- **技术栈**：自动探测 Java 后端，判断不了会问你，也可以直接说。没有对应技术栈包的项目（Python、Go、前端等）只装基础集；界面类项目（网页、小程序、App）说一句「按走查验收」，tasks 规则就不按严格 TDD 规划。
- **栈内差异**：Java 项目用到 JPA、Lombok 与否，按构建文件里有没有声明来定，用到才写对应的核对条款。
- **选装模块**：领域事件完整性。默认不装，提一句就会加上。
- **重复执行**：幂等。技能升级后重跑，项目没改过的条目会更新，项目改过的保留并提示。
- **选择落盘**：`openspec/bootstrap.json` 记录技术栈、profile、模块和条目指纹，随项目提交。

想自己确认，在项目里执行（路径换成技能的安装位置）：

```bash
node "$HOME/.agents/skills/openspec-bootstrap/scripts/bootstrap.mjs" verify . --change <已有的 change 名>
```

`ok` 为 true，说明 OpenSpec 实际下发的规则与计划一致。

## 验证与排查

**确认已加载**：新开一个 Claude Code 会话，输入 `/openspec-`，补全列表里应出现 `openspec-bootstrap`、`openspec-ff-plan` 等 6 个技能。

手动安装的，还可以确认链接到位。下面命令的输出里，这 7 个技能的 `LinkType` 应为 `Junction`，`Target` 在 `~\.agents\skills\` 下。

```powershell
Get-ChildItem "$HOME\.claude\skills\openspec-*","$HOME\.claude\skills\maven-mirror-switch" -Force | Select-Object Name, LinkType, Target
```

**常见问题**

- **技能不在列表里**。Claude Code 只扫 `~/.claude/skills/`，不扫 `~/.agents/skills/`，技能在前者缺失就对 Claude Code 不存在。补一条链接，再执行 `/reload-skills`：

  ```powershell
  New-Item -ItemType Junction -Path "$HOME\.claude\skills\<技能名>" -Target "$HOME\.agents\skills\<技能名>"
  ```

- **`openspec-ff-plan` 找不到 `openspec-ff-change`，或 `openspec-pipeline` 跑不起来**。官方技能集没装，或当前 agent 看不到它，回到「环境要求」。
- **design 没按分级模板生成**。当前项目没装分级配套，见上一节。
- **`openspec init --tools a,b` 报 `Invalid tool(s)`**。逗号列表要用引号包住：`--tools "a,b"`。

## 卸载

方式一装的，按技能名卸载：

```bash
npx skills remove openspec-pipeline -g
```

方式二装的，先删链接，再删技能目录：

```powershell
$n = 'openspec-pipeline'
(Get-Item -Force "$HOME\.claude\skills\$n").Delete()      # 只删链接本身
Remove-Item -Recurse -Force "$HOME\.agents\skills\$n"     # 再删技能目录
```

```bash
rm  ~/.claude/skills/openspec-pipeline          # 末尾不要带斜杠
rm -r ~/.agents/skills/openspec-pipeline
```

## 目录结构

```text
skills/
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
├── fixtures/                             # OpenSpec CLI 默认配置样本
├── openspec-bootstrap/bootstrap.test.mjs
└── openspec-pipeline/                    # 桌面预检、CLI、全流程与看板测试
```

新增技能时，在 `skills/<技能名>/` 下放 `SKILL.md`（frontmatter 至少写 `name` 和 `description`）和附属文件。提交推送后，各机器按「更新」一节同步。

## 开发与测试

在仓库根目录执行：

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
