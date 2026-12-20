# OpenSpec 本地串行调度器

单模块 Maven 适配器强制离线。准备计划时在受信隔离副本以相同工具链运行 `python -I <maven-mirror-switch目录>/scripts/maven.py auto`，确认依赖已就绪。任务包约定 mvn -o。保持独立调度器的超时、SQLite 与 nonce，禁止写原生断点。

本页只用于独立 CLI。ZCode 桌面普通和闲时任务按 [桌面运行规则](zcode-desktop.md) 使用原生子智能体。不要在含完整流程断点的 worktree 中初始化 SQLite。调度器创建数据库前检查状态文件是否存在，不读取其内容。

## 手动选择入口

原生是默认值。仅用户明确手动选择 `$openspec-pipeline NAME --runner claude`、`--runner codex`、`--runner zcode` 或 `--runner auto` 才走本页。auto 只在明确独立模式后根据已选执行器或可信当前宿主选定，不能唯一定位时停止。用户只要求准备实验时输出计划和启动命令，绝不提前 launch。闲时、只读查询、限流降级均不能触发。

1. 主代理根据 explore、项目规则及[自主决策](autonomy.md)核准需求和前置依赖。用[上下文索引](context.md)查目标文件与测试风格。自动准备树外 UTF-8 manifest，字段为 change、tasks、specFiles、regression，可选 timeoutMs、executor、progress、delivery。沿用下方完整计划的同名值，把 pipeline 内的字段提到顶层，省略 mainBranch、baseSha、branch。任务范围及预期用例不可推断时停止，不得填通配授权或虚构测试。
2. 自动选用已核验的外部测试适配器。单模块 Maven Surefire 可用 `["python","-I","<技能绝对目录>/scripts/maven-receipt.py","SampleTest"]`，expect 为全限定类名#方法名，多个类逐个传参。要求 Python 3.9+、可执行 mvn、默认 target/surefire-reports 和支持 surefire.reportNameSuffix。以唯一文件名筛选本次 XML，跳过、空结果和构建失败不能冒充成功。不覆盖 Failsafe、多模块或定制报告路径。其他项目按下方 nonce 协议在仓库外生成并用正反例核验专用适配器。
3. 在主仓库根执行 `node S/plan.mjs codex|claude|zcode|auto MANIFEST OUTPUT [--no-merge]`，S 是 scripts 绝对目录。输出新计划到项目外，默认本地卡片和 ff-only，不会启动 CLI。核对 JSON、实际命令和基线后，用户明确要求运行才用下文 launch。review 及 --no-merge 禁提交。执行前不改旧计划，启动后不自动切换执行器。共享仓库交付锁冲突时保留断点，核查后恢复。

## 范围与选择

主会话收口业务决策，核对可信的任务计划、命令、文件授权和交付方式。独立进程接手后无需主会话保活。电脑须保持运行，主会话可以处理其他项目或按需查询。独立 CLI 使用普通模型额度。不要把计划字段或执行权限交给被调度的模型决定。

| 计划 | 执行范围 | 终点 |
| --- | --- | --- |
| 无 `pipeline` 的旧计划 | 已隔离的 worktree 中逐任务编码与独立验收 | 人工审查前 |
| `pipeline.delivery = "review"` | 从已拍板的 explore 开始，自动补规格、校验、对账、实施、验收、回归、双审、修复与复验 | 写本地报告，保留未提交改动 |
| `pipeline.delivery = "ff-only"` | 完整计划默认值，显式 review 除外 | 检查通过后常规提交并快进合回，保留本地审计记录 |

完整调度按 SQLite 阶段推进，不复用桌面 JSON，不重入主会话流程。三个选项均不推送 Git 远端、不归档、不自动删除分支或 worktree。只看进度直接用[主会话卡片](progress.md)或[看板](#进度看板)。

使用 Node.js 22.20+ 的内置 node:sqlite、child_process、node:test，无需单独安装 SQLite。部分版本会提示 SQLite 为实验性功能。由可信的项目测试命令把本次测试转换成统一 JSON 回执。

## 运行契约

- 一份可信的本地计划固定 change、分支、基线提交、按序任务、逐任务文件白名单、测试命令、预期用例和时间预算。启动核对真实 linked worktree、分支和 HEAD。保留初始未提交内容的指纹，要求操作者先核查。每轮核对暂存、未暂存和未跟踪文件的变化。忽略文件、外部服务与任意命令的副作用不在 Git 保护范围内。只在受信任的隔离环境运行。
- SQLite 放入该 worktree 专属的 Git 管理目录，不随源码交付。事务内抢占工作区，跨 change 互斥。进度只由拥有运行权的调度器推进，控制命令通过事务提交请求。计划摘要防止换计划误续。桌面流程使用 `workflow-state.json` 记录进度，本地调度不读写该文件。每个 worktree 同一时间只维护一条活动计划。
- 按任务发起全新普通前台 CLI，显式 cwd 和参数数组，无 shell。Claude Code 禁用 Agent，ZCode 使用明确的 CLI 入口、guarded 权限并关闭后台派发。提示词禁止再派发和运行流水线，子进程环境标记阻止递归。本地模式不支持闲时投递。CLI 参数和提示词不构成沙箱。
- 先记录任务、尝试序号、时间和执行器，再记录子进程 PID。只接收本次管道输出，等待进程关闭。退出码为零、明确成功、变更范围正确、指定任务已勾选才进入测试。由调度器独立运行测试，要求零退出、本次唯一凭据、无失败、所有指定用例实际通过。旧报告、空输出、模型错误、测试缺失均不能推进。成功才原子记录断点。失败保留现场，从首个未验证任务继续。
- pause 和 takeover 是协作请求，阻止下一次派发，等待正在执行的前台命令收尾。接管后只允许人工核查再显式恢复。父进程意外消失时拒绝自动解锁，核对记录的进程和工作区后才可继续。PID 存活仅用于保守拒绝，无法证明进程树已清空。不能确定时保持暂停。
- 仅可信限流事件且重置时间明确、目录未变时等待，最多自动重试一次。无可靠时间、取消、权限请求、静默超时或异常退出均暂停。首版不能可靠证明无残留写入者，异常退出不盲重试。人工排查后显式续跑。工作区变化可能使之前的绿灯失效，恢复时保守复验。
- 每次尝试单独记账，包括失败和限流。分别记录普通输入、缓存写入、缓存读取和输出，未知值单列缺失，不推断价格。新任务不复用历史会话，不累计流式中间帧。按序号查询增量报告。SQLite 和 Markdown 保存结构化的审查依据和阻塞清单，不保存完整提示词和原始日志。较大的审查差异临时放在工作树 Git 管理目录，按源代码敏感度保护该目录。

## 验证边界

自动化测试使用模拟进程，以 CLI 和本地回执为公共接口。真实客户端验证需在隔离工作区单独运行。

| 接口 | 可验证 | 不覆盖 |
| --- | --- | --- |
| start / status / pause / takeover / resume | 跨进程互斥、停止原因、崩溃恢复和任务断点 | Orca 界面及任意外部写入者 |
| 前台执行器与独立测试命令 | 参数、工作目录、异常、限流、任务和新鲜测试证据 | 真实登录、权限策略、模型效果、业务环境 |
| report | 分项计数、缺失值、增量游标与去重 | 账单、历史会话累计、实际节省比例 |

Windows 上使用 Codex CLI 0.179.0 和本地模拟响应验证了 CLI 参数、stdin、启动警告、JSONL 消息和用量解析。完整流水线测试使用模拟执行器，未验证真实模型的编辑质量。

在 Windows 的独立 worktree 中，Claude Code 2.1.351 和 ZCode CLI 0.18.4 分别用 `json`、`stream-json` 完成过相同的小任务。每次都从 7 个用例中 4 个失败的状态开始，由 CLI 直接编辑已有文件并勾选任务，再由调度器独立验证 7 个用例。四次均一次通过。流式报告还记录了 Read、Edit。该结果只覆盖这些版本和当时的本机配置。权限拒绝、异常退出、限流和恢复以模拟测试为准。

后续按同一提交、模型、普通通道和验收覆盖做配对试验，比较每项验收的用量、耗时、重试、人工介入及漏测。先验证无重复写入、无误放行与可恢复性，再评估成本。

## 操作指南

### 1. 先确认隔离与授权

需要 Git、Node.js 22.20+ 和已配置的 Codex、Claude Code 或 ZCode CLI。完整模式还需要 OpenSpec CLI，Windows 使用 PATH 对应的 npm 安装目录。先确认 `git status --short`、`git branch --show-current`、`git rev-parse HEAD` 与授权范围。不要向调度器提供不可信计划或可被执行器篡改的测试适配器。确保没有其他代理、手工测试或共享测试环境的并发使用者。

- 从主仓库根目录用 `launch` 启动完整模式。基线提交须含已拍板的 `openspec/changes/<name>/explore.md`。缺少拍板时先在主会话收口，未获提交授权时停止并说明。已有规格可随基线提交。自动在主仓库同级创建 `<仓库名>-pipeline-<name>`，使用 `pipeline/<name>` 分支，绝不覆盖已有目录。仅带入 Git 基线，不复制本地密钥或未提交文件。
- 已有隔离 worktree 使用 `start`，完整模式要求干净的起点。旧计划仍允许已核查的初始修改。`status`、`resume`、`pause`、`takeover`、`report` 都在对应的 **linked worktree 根目录** 执行。主会话可从任意仓库根目录查询看板。

本地数据库是 `git rev-parse --absolute-git-dir` 下的 `pipeline.sqlite`。每个隔离工作区只接受一份计划，包括完成后。新计划另用新 worktree。删除 worktree 前导出报告，Git 管理目录被清理会丢失断点和历史。不得通过删除数据库解锁。

### 2. 在工作区外准备 UTF-8 JSON 计划

以下仅演示格式。替换完整基线哈希、分支、程序入口、任务清单和测试命令。所有命令在工作区根目录运行，路径写成独立参数。启动真实客户端可能产生费用。先用模拟执行器确认协议，实际使用前须单独确认授权和 CLI 版本。

```json
{
  "change": "sample",
  "branch": "pipeline/sample",
  "baseSha": "<完整 HEAD 哈希>",
  "executor": { "kind": "claude", "channel": "normal", "command": ["claude"], "format": "stream-json" },
  "timeoutMs": 600000,
  "progress": {
    "enabled": true,
    "target": "auto",
    "intervalMinutes": 10,
    "notifyOnStageChange": true,
    "notifyOnBlocked": true,
    "notifyOnCompleted": true,
    "skipUnchanged": true
  },
  "pipeline": {
    "mainBranch": "main",
    "delivery": "review",
    "specFiles": ["specs/total/spec.md"],
    "regression": {
      "test": ["node", "D:/plans/verify-all.mjs"],
      "expect": ["total#empty", "total#positive", "order#checkout"],
      "baselineFailed": []
    }
  },
  "tasks": [
    {
      "id": "1.1",
      "files": ["src/total.js", "tests/total.test.js"],
      "test": ["node", "D:/plans/verify-total.mjs"],
      "expect": ["total#empty", "total#positive"]
    }
  ]
}
```

- `tasks` 按数组顺序执行。每个编号必须唯一，对应 `openspec/changes/<change>/tasks.md` 中一条未勾选任务，例如 `- [ ] 1.1 计算总和`。已有已完成任务应从新计划中排除。文件按精确相对路径授权，使用正斜杠，不支持通配符。除这些文件外只允许把当前任务改为 `[x]`。测试产物应在忽略目录或工作区外。
- `executor.command` 是可执行文件或解释器与脚本组成的参数数组。只传入口，不追加 CLI 选项。计划启动后不能换引擎或改协议。命令中不要包含密码、令牌或会话标识。
- Windows 上 `["claude"]` 从 PATH 查找原生程序或 npm 安装目录下的原生程序。`["zcode"]` 使用当前用户本地应用数据目录下的独立 ZCode CLI。自定义安装可明确指定 Claude 原生程序，或用 `["node","<已核对的 zcode.cjs>"]`。不执行 PowerShell、批处理启动脚本或 ZCode 桌面程序。其他系统按配置的 CLI 入口运行。
- Claude Code 和 ZCode 都以普通前台方式工作，禁用 Agent、Task、Bash 和 Skill。Claude 旧计划仅 Read、Edit，完整计划的写入阶段增加 Write，审查只给 Read。ZCode 使用 guarded，关闭自动后台派发和动态工作流，审查禁用 Edit、Write、ApplyPatch。所有审查都复核文件指纹。测试命令由调度器运行。没有自动提权或按模型回答代写文件的步骤。子进程不继承 Orca 控制变量，其他环境和客户端自身的配置仍可能生效。
- Codex 计划用 `{"kind":"codex","command":["codex"]}`。Windows 从 PATH 定位 codex.exe 或 npm 的 @openai/codex/bin/codex.js。auto 优先使用清单里的执行器，否则按 CODEX_THREAD_ID 或 CLAUDECODE 选择，两者同时存在或都缺失时须显式指定。
- Codex 每步用 `codex exec --json --ephemeral`，从 stdin 读取任务。关闭子代理和 Apps，审批策略为 never，写入使用 workspace-write，审查使用 read-only。仅允许本地只读查询和授权补丁。沙箱无法限制到单个文件，仍要核对变更范围。只在可信工作区和已检查的客户端配置下运行，检查 MCP、钩子及权限，禁止绕过沙箱。
- Codex 固定使用 JSONL。只接受单轮 turn.started 到 turn.completed 的最后一条 agent_message。编辑必须回复 EDITED，审查必须提供约定的 JSON。异常、拒绝、缺失终帧或非零退出均暂停。保留末帧 input_tokens、cached_input_tokens、cache_write_input_tokens、output_tokens，缺失项标记未知，缓存读取包含在输入中。
- Claude Code 和 ZCode 的 `executor.format` 默认 `json`，也可设为 `stream-json`。例如 `{"kind":"zcode","command":["zcode"],"format":"stream-json"}`。普通模式只接受单个 JSON 对象。流式模式按行读取事件，要求最后一条为唯一的 `type=result`。单对象或单行限制约一百万字符。报告的 `tools` 只记录观察到的文件工具名，不代表调用已成功。普通模式无工具事件时该数组为空。
  - Claude 需要 `type=result`、`subtype=success`、`is_error=false`。ZCode 原生回执需要非空 `response`、正整数 `eventCount` 和 `projection.status=idle`。普通 JSON 兼容旧包装器的 `{"success":true}`。只有退出码为零且没有错误、拒绝、取消或明确的 BLOCKED 回复才进入文件和测试验收。
  - 只统计末条回执的 `usage`，不累加中间事件或会话投影。Claude 读取 `input_tokens`、`output_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`。ZCode 对应 `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheWriteTokens`。各项保留客户端原值，输入可能已包含缓存，不把四项相加推断总量或费用。
  - 完整计划按[额度恢复](recovery.md)等待，支持结构化 retryAfterMs 和可识别的明确重置时刻。旧计划仍限 60 秒且首次执行加等待必须在 timeoutMs 内。每条前台命令独立限时。只有标准错误给出限流提示时暂停核查，不据此自动重试。
- 调度器给子进程传入 `PIPELINE_TASK` 和本次进程专属的 `PIPELINE_NONCE`。独立测试命令须真实运行指定测试，仅从本次执行生成的结果提取用例，跳过用例不能计入通过。标准输出示例为 `{"nonce":"<本次测试的 PIPELINE_NONCE>","passed":["total#empty","total#positive"],"failed":[]}`。退出非零、失败非空、缺少预期用例或凭据不符均暂停。凭据防串用，无法识别包装器把旧报告重新贴上新凭据的行为。

### 3. 运行和接管

新计划建议按[主会话卡片与自动通知](progress.md)选择目标。示例里的 auto 在 Orca 原生聊天下会向发起会话发送更新，可能产生模型用量。只做本地验证时改成 local。旧计划省略 progress 时只支持手动卡片，不自动通知。不要为已启动的计划补字段，避免改变计划摘要。

以下为独立终端中的 PowerShell 示例。先将 `$runner` 设为本技能 `scripts/runner.mjs` 的位置，`$plan` 设为计划文件位置。每行按需执行。只做模拟验证可跳过本节，在本仓库根目录运行 `node --test tests/openspec-pipeline/runner.test.mjs`。

```powershell
$scripts = "$HOME/.agents/skills/openspec-pipeline/scripts"
$runner = "$scripts/runner.mjs"
$plan = "D:/plans/sample.json"
# 在主仓库根目录自动创建并独立运行。去掉 --detach 可在本终端等待
node $runner launch $plan --detach
# 改用已有 worktree 时在该目录执行下一行，与 launch 二选一
node $runner start $plan
# 在同一个 worktree 的另一终端查看进度或发出控制请求
node $runner status
node $runner pause
node $runner takeover
node $runner report
node $runner report --since 2
# 根据停止原因选择一种续跑方式
node $runner resume $plan
node $runner resume $plan --checked
```

- 标准输出为 JSON。退出码 0 表示命令完成或请求已登记，1 表示拒绝或输入错误，2 表示暂停或接管。`launch --detach` 等待子进程登记 SQLite 后返回 root 和 pid，后续在 root 运行管理命令。看到 `running` 和 `request` 时仍须等待，不要立即改文件。前台命令收尾后才停止，已开始的提交或合并不保证能中途取消。旧计划最后一项验收通过后为 `done`，完整计划还须通过回归、双审和交付阶段。超时会尝试终止直接子进程。关闭调度终端可能留下子孙进程。
- `status` 查看 `completed`、`active`、`retryAt`、`reason`。测试失败可原计划续跑。遇到 `interrupted`、`timeout`、`abnormal-exit`、`scope`、`rate-limit` 等情况，在 Orca 或系统工具中核查进程树、配额、测试环境、差异与任务勾选。人工接管或工作区变化同样需要明确核查。只有确认所有旧写入者已退出、可以重试时才使用 `--checked`，它无法绕过活跃进程、分支、基线或计划检查。核查后现场有变化时，先重跑已完成任务的验收命令，无需再派执行器改写这些任务。
- `report` 输出已结束尝试的序号、任务、引擎、起止毫秒时间、退出码、通过的预期用例和停止原因。将返回的 `cursor` 作为下次 `--since` 值，得到该序号之后的增量。四项 `tokens` 为已知小计，对应 `missing` 为缺失次数。中断中的尝试待核查续跑后以 `interrupted` 入账。游标与当前工作区绑定。

### 4. 完整计划的门禁

1. 计划固定可写业务文件、测试适配器和验收覆盖。`specFiles` 相对变更目录，列出每个 `specs/<能力名>/spec.md`。缺失产物由单独的 CLI 生成。规格写入仅允许 proposal、design、tasks 和列出的规格。执行 `openspec validate <name> --type change --strict --json --no-interactive`，核对任务，再由只读审查员检查拍板传递链。
2. 分任务验收后执行 `regression.test`。与任务测试使用相同的一次性 nonce 和 passed/failed 协议。回归必须实际覆盖全部 `expect`。已确认存量失败可列在 `baselineFailed`，不得与必过用例重叠。仅有明确基线失败时允许回归退出 1。测试适配器须能识别意外退出，不能复用旧报告。
3. 两个独立前台审查进程依次核对完整性和缺陷。审查须返回包含 verdict、findings 和 evidence 的 JSON，拒绝含糊文本、越界写入和权限错误。规格和代码各最多修复两轮，代码预算由单测失败、回归失败和双审阻塞共用。修复后复验已实施的任务，重新回归并双审。超限保留现场，禁止反复自动恢复。
4. `ff-only` 仅在主分支与计划一致、主工作区干净且 HEAD 仍为基线时尝试。暂存仅含本次允许的改动与交付前报告。保留提交钩子，检查提交树、父提交和主分支，再对已验证的 SHA 快进。钩子拒绝时核查原因，暂存快照完全一致才可用 `resume --checked` 重试。提交后主分支变化时保留交付分支并标记 `manual`，绝不强制合并。若提交时进程崩溃，先核查 Git 历史，不能盲重跑。
5. 查看 `status` 的 `stage`、`delivery`、`commit`、`report`。暂停或结束后，完整报告在数据库同目录的 `pipeline-report.md`，包含最终状态、验收、审查依据、修复计数及交付结果。自动提交中附的是提交前审查快照。旧计划的 done 仅代表按计划验收结束。

## 进度看板

```powershell
$board = "$HOME/.agents/skills/openspec-pipeline/scripts/dashboard.mjs"
node $board
node $board --repo "D:/projects/orders" --repo "D:/projects/payments" --port 4380
node $board --json
```

三行按需选择。默认读取当前 Git 仓库的所有独立调度 worktree。服务仅绑定 127.0.0.1，默认随机端口，打开打印的网址即可。界面每 3 秒刷新，可按状态筛选、选择工作区、查看任务与用量。模型名未上报时按执行器分组。浏览器支持且用户允许通知时，点“开启桌面通知”后，在页面保持运行时提示暂停、异常和结束。浏览器休眠、关闭或系统免打扰可能阻止通知。Ctrl+C 只关闭看板服务。看板无写入接口，不显示审查正文或原始日志；同机进程仍可能访问本机端口。

## 边界

互斥只覆盖本调度器。无法约束编辑器、手工命令、其他工作区共用的服务或脱离前台的后代进程。Git 检查是事后验收，无法阻止越界写入，也不会自动回滚。业务取舍、凭据、模型用量授权、可信命令和真实测试覆盖仍由人负责。主工作区在交付期间须避免并发操作。
