---
name: openspec-bootstrap
description: 把 OpenSpec 纪律配置装进项目：探测技术栈，生成 openspec/config.yaml（分级 design 规则、行为组 TDD 和风险复验、编辑预检等），并分发三级 design 模板。新项目从 openspec init 起一次配齐；已有项目按键增量合并，遇到冲突询问是否替换，可选初始化 Docker 本地开发环境。当用户说「初始化 openspec」「新项目上 openspec」「把这个项目也配上」「配置分级 design」「安装分级模板」「给项目配 spec-driven 工作流」，或要给已有 OpenSpec 的项目启用分级 design 时使用，即使只说「把这个项目也配上」也应触发。
license: MIT
metadata:
  author: yyl
  version: "2.3.0"
---

# OpenSpec Bootstrap

需要 OpenSpec CLI（按 2.2.0 验证）和 Node.js 22.20+。

把 OpenSpec 纪律配置装进目标项目，管理 `openspec/config.yaml`、`openspec/templates/` 和 `openspec/bootstrap.json`。同目录安装 test-environment 1.3 时，detect 和 plan 还会返回 testEnvironment。apply 自动适配已识别的 Spring Boot 测试基类及兼容夹具，生成 test-environment.json。仅需调整规则时用定向编辑保留项目其他文件。

流程只有一份。技术栈的差异都在数据包里（`assets/stacks/`），不用为不同语言改流程；确定性操作交给脚本，agent 只负责判断和沟通。

## 配合 Pipeline 4.x

设计级别决定模板。实施复杂度决定哪些工作可在同一上下文连续推进，验证风险决定独立复验范围。默认按业务结果规划数字任务，逐场景关联验证，允许同一行为组内合并同阶段测试。保留测试先行、权限与事务等风险验证。走查模式给出步骤和预期。Java 项目仅在 Maven 构建时加入原生流水线入口提示。

升级时检查 plan 中的 previousKey、action 和 warnings。即使旧条目与托管指纹一致，已有规则的更新、恢复、删除、合并和范围变化也先让用户决策。项目改写或未托管的旧规则保留并提示，不能据此声称新版已生效。只改现有 config.yaml 时不顺带创建 bootstrap.json 或替换模板，不改已生成的变更。

## Java 项目规则联动

同级安装 project-rules 时，Java 服务初始化和升级默认在四个子命令都传 `--project-rules`。只改 OpenSpec、用户明确跳过项目规则、缺少同级技能或非 Java 项目时不用该开关，说明未联动。旧 CLI 路径会自动更新未改过的托管内容，遇到 update、模板更新、旧键迁移或恢复时必须先展示并取得确认，否则不执行 apply。仅迁移项目指令时用同级 project-rules 单独运行。

联动时读取同级 `project-rules/SKILL.md`，遵守其迁移和二次确认流程。检查 projectRules.facts、legacy、changes、pending、errors、warnings 和顶层 conflicts。旧入口和每个删除都单独询问，确认所有独有规则已在新位置保留。新文件存在语义冲突也须询问。projectRules 决策放入同一 --decisions 文件的 projectRules 数组，和原 rules、devCompose 分开。重新 plan 后仅在 projectRules.status 为 READY、conflicts 为空且其他变更均获授权时 apply。禁止组合 --replace。汇报保留的旧入口、容量、实际写入及待验证项。

## 输入

| 参数 | 含义 | 默认 |
| --- | --- | --- |
| 目标项目路径 | 可以有多个 | 当前目录 |
| `--stack <id>` | 技术栈 id | 探测结果，其次上次记录 |
| `--profile <p>` | `standard` 或 `full` | 新项目 `full`；已有自定义配置的项目 `standard` |
| `--modules <a,b>` | 选装模块 | 不装 |
| `--set key=value` | 栈选项，如 `build=gradle` | 探测结果 |
| `--language <语言>` | 产物语言 | 简体中文 |
| `--decisions <file>` | plan、apply 共用的临时 JSON 决策文件 | 不覆盖冲突，不创建开发文件 |
| `--replace` | 已有自定义配置时整体替换 | 关闭 |

把用户的话映射成参数，用户没表达的不替他决定：「全套」是 `full`；「只加分级，别动我的配置」就是默认的增量合并；只有用户提到某个选装模块对应的话题（如领域事件），才加 `--modules`。

## 可用脚本

- **`scripts/bootstrap.mjs`** — 四个子命令 `detect`、`plan`、`apply`、`verify`，结果都是 JSON，`--help` 看用法。零依赖，不提问，`plan` 不写文件。

下文 S 代表当前加载的 SKILL.md 所在目录。执行前替换为实际绝对路径，保留引号。交互时按下方选择题约定收集决策。

### 交互选择题

用户已明确的决定、可靠探测结果和仍有效的历史选择直接采用。其余需要选择时，必须优先调用宿主的可点选提问工具。ZCode 和 Claude Code 用 `AskUserQuestion`，Codex 用当前会话提供的 `request_user_input` 或 `request_user_input_async`。按实际工具参数调用，只有交互会话缺少可用工具时才用文字列出编号选项。不要让用户手写 JSON、参数或规则 ID。

- 技术栈或栈选项有歧义时，把候选值和简短说明做成单选题。
- 每条规则冲突一题，题目说明规则名和影响，选项为「保留项目规则」「采用新版」「合并后确认」。选合并后先拟好文案，再让用户点选「采用合并稿」「继续调整」「保留原文」。普通项较多时可先询问「逐条选择」「全部保留」「全部采用新版」，批量决定仅涵盖已展示的普通项，排除红线和手工处理项。
- 开发环境单独一题，选项为「生成推荐配置（列出实际服务）」「自选中间件」「跳过」。自选时用多选；仅支持单选时列「仅 MySQL」「仅 Redis」「两者都选」。已有托管配置需要更新时改问「保留现状」「按预览更新」「自选中间件」。
- 能合并提问时把独立问题放在同一轮，超过宿主限制就分批。等用户实际提交后再将答案映射为下文的决策文件。取消、未答、预选均不代表授权，不执行依赖该答案的写入。

## 流程

### 1. 探测

```bash
node "S/scripts/bootstrap.mjs" detect "<目标>"
```

读 `stack`、`confidence`、`options`、`state`、`availableStacks`。

### 2. 定参数

优先级：用户明说 > 上次记录（`openspec/bootstrap.json`）> 探测 > 默认。

- `confidence` 是 `high`：技术栈直接用，不再问。
- 探测不到或有歧义：让用户在 `availableStacks` 里选。用户指定的技术栈没有栈包时如实说明，按 `generic` 只装基础集；用户说明是界面类项目（网页、小程序、App）时加 `--set verify_mode=walkthrough`，tasks 规则就不按严格 TDD 规划。
- `unresolved` 非空：问用户这些选项，用 `--set` 传回去。能从仓库看出来的不要问；没问到也不影响写入。
- 无法和用户确认（子代理、非交互）：停下并说明缺什么，不要猜。

### 3. 出计划

在 plan 和 apply 中传入相同的 `--tools`。优先使用用户指定值，否则按当前宿主选择 Codex 的 `codex`、ZCode 的 `zcode` 或 Claude Code 的 `claude`，未知宿主用 `agents`。

```bash
node "S/scripts/bootstrap.mjs" plan "<目标>" [参数]
```

看 `config.mode`、`config.diff`、`config.changes`、`templates`、`warnings`、`init`。

| `config.mode` | 含义 | 动作 |
| --- | --- | --- |
| `write` | 项目没有配置，或只是 init 默认配置 | 继续 |
| `merge` | 已有自定义配置，按键增量合并 | 把 `changes` 里要新增的条目告诉用户，继续 |
| `replace` | 带了 `--replace` | 先把 `config.diff` 给用户看，确认后才能执行 |
| `manual` | 脚本看不懂这个布局 | 不执行 `apply`。按 `config.items` 手动合并：已有的同名条目跳过，缺的追加 |

#### 在写入前集中确认

1. 有 conflicts 时逐项列出 id、旧文、新文和对执行的影响，询问保留、替换还是合并。用户可一次选择所有已展示的普通条目。权限、安全、事务等项目红线单列确认。合并先展示包含新键的单行最终文案。manual 或重复键仅供手工复核。检查其它键是否有明显语义冲突，引用原文说明。自定义模板另列，禁止用 --replace 代替单项处理。
2. devCompose.status 为 ASK 时，同轮询问是否为 recommended 生成 docker/docker-compose.yml、.env.example、README.md 和 .gitignore（均在 docker/），允许选择 mysql、redis 子集或跳过。用户明确要求时也可在 NONE 下指定服务。EXISTING 或 MULTIPLE 展示路径、缺失项及不兼容镜像，沿用已有文件。MODIFIED、OCCUPIED、UNSAFE 不覆盖。REVIEW 展示计划，确认后才能更新。UNAVAILABLE 说明需要同级 test-environment 1.3。不能仅因选 full 就创建开发环境。
3. 把已确认选择写到工作区外的临时 JSON，规则复制 plan 中 id、currentHash、proposedHash，choice 选 keep、replace、merge，只有 merge 需要 text。开发选择可省略、用 {"choice":"skip"} 或指定 generate。示例中的省略号换为实际摘要。

~~~json
{"rules":[{"id":"context/连续实施：","currentHash":"…","proposedHash":"…","choice":"replace"}],"devCompose":{"choice":"generate","services":["mysql","redis"]}}
~~~

4. 用 --decisions 重新 plan 并核对最终差异，apply 传相同文件，结束后清理临时文件。过期决定重新预览。非交互时保留未决条目并明确汇报，不记录为已选择。已确认保留或合并且双方未变时不重复询问。只调整规则时仍按前述定向编辑约定处理。

### 4. 初始化（仅当 `init.needed` 为 true）

核对并执行 `init.command`。PowerShell 里逗号列表要加引号，如 `--tools "codex,claude,zcode"`。

### 5. 执行

用和 `plan` 完全相同的一组参数运行 `apply`。退出码 2 表示没有写入任何文件，回到第 3 步按 `manual` 处理。

### 6. 验证

```bash
node "S/scripts/bootstrap.mjs" verify "<目标>" [--change <已有的 change 名>]
```

`ok` 为 false 时按 `checks` 修复后重跑。

## 项目知识索引

在实际初始化完成、当前目录为 Git 仓库根且同级安装了 openspec-pipeline 4.0+ 时，用 Node.js 22.20+ 运行同级 `openspec-pipeline/scripts/context.mjs`，按其 references/context.md 准备可复用的项目知识索引。只在本地 Git 管理目录写索引，禁止写入密钥或未脱敏源码。只读、预览、非 Git 目录或缺依赖时跳过，后续 Pipeline 可补建。4.2 的初始化仅预热本树，已核实合回后由 Pipeline 按提交发布共享索引。

## 汇报格式

| 项 | 内容 |
| --- | --- |
| 技术栈 | id、来源（探测 / 用户指定 / 上次记录）、选项取值 |
| 配置 | 模式、profile、context 行数、各 artifact 规则条数 |
| 模板 | 写入 / 跳过 / 因项目改过而保留 |
| 选装模块 | 已装的；没装但适用的（`hints.availableModules`）列出来供用户选 |
| 验证 | 通过，或缺什么 |
| 提醒 | 项目没有 AGENTS.md 时，说明配置里「见 AGENTS.md」的引用悬空；带上 `hints.notes` 里和这个技术栈有关的注意事项 |

多个项目逐个走流程，逐个汇报。

## 边界

- 只改上述托管文件、计划内的测试适配和明确选择的开发文件。列明 devCompose.status、changes 和 validation。仅校验生成的配置，不启动容器、不拉镜像、不写真实密码。列明 testEnvironment.changes、excluded 和 reason。READY 表示结构已就绪，按 test-environment 的步骤另验定向复用与冷全量。REVIEW_REQUIRED 或 UNSUPPORTED 时不强制启用。已有 change 和 specs 保持原样，不动 `openspec config profile`。
- 技术栈、profile、选装模块、是否覆盖，都由用户或探测决定；`--replace` 必须有用户的明确要求
- 仅联动 project-rules 时管理项目 AGENTS.md、细则和独立指纹。任何旧入口删除必须由用户明确逐项选择。
