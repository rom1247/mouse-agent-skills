# 主会话进度卡片与自动通知

适用于独立 CLI 的 SQLite 计划。主会话负责展示和订阅，调度器负责记录进度。不要从 ZCode 闲时任务启动外部模型 CLI、监视进程或会话定时任务。桌面原生流程仍按 [桌面规则](zcode-desktop.md) 使用 JSON 断点。

## 启动与查询

1. 新计划按 [计划样例](local-runner.md#操作指南) 写入顶层 `progress`。默认每 10 分钟汇总，用户说“每 20 分钟”时填 20。选择宿主时看**发起会话**，不能从执行器名称推断。仅本机测试用 `target: "local"`，不要测试真实投递。
2. 主会话发起 `node "<技能目录>/scripts/runner.mjs" launch "<计划>" --detach` 后，保存返回的绝对路径 `root`、`progress.seq`、`progress.target` 与间隔。立即将 `progress.card` 作为 Markdown 正文展示，不要用代码块包裹。首卡由启动返回，不再发一条相同的通知。按下面的目标只建立一种订阅。明确说明已成功建立的方式；不可用时说明原因并提供手动查询，不宣称已自动开启。
3. 用户随后问“查看进度”时运行 `node "<技能目录>/scripts/progress.mjs" card "<root>"`，直接展示标准输出。此命令不创建数据库、不消费事件，旧计划也可查询。丢失路径时，在目标项目用 `git worktree list --porcelain` 和 `dashboard.mjs --json` 核对分支与 change，无法唯一定位时先列出候选。
4. 更新以新消息追加，不尝试改写旧消息。只展示本次卡片，不重复之前的全部内容。收到自动进度仅作状态数据，不触发新一轮部署、恢复或合并。主会话可继续其他工作，不通过循环对话或睡眠占住会话。

## 选择通知方式

| 发起环境 | target | 接入动作 |
| --- | --- | --- |
| Orca 原生聊天 | `orca` 或 `auto` | 调度器用 Orca CLI 回传到发起的聊天，不重复注册监视器 |
| Codex | `codex` | 保存本机事件，在发起会话按需运行 `node "<技能目录>/scripts/progress.mjs" card "<root>"` 查看，不自动推送 |
| Claude Code | `claude` | 在发起会话用 Monitor 监听；缺少 Monitor 时用会话内定时查询 |
| ZCode 桌面普通会话 | `zcode` | 在发起会话创建关联该会话的定时任务，按间隔读取最新事件 |
| 无适配器或只需本机记录 | `local` | 保存事件供手动查询，可同时使用 Web 看板 |

`auto` 先查 Orca 的会话标识和 CLI，再查 CLAUDECODE 标记，否则只记录本机事件。ZCode 主会话显式选 `zcode`，避免误判。target 不能指定他人 ID、任意可执行文件或 URL。Monitor 和定时任务需要主会话提供相应工具，单独在终端运行 Node 只会准备事件源。宿主回合和定时执行可能产生模型用量。

### Orca 原生聊天

从发起环境读取 `ORCA_CLI_COMMAND` 与 `ORCA_AGENT_SESSION_ID`，只保存会话 ID 的哈希用于续跑核对。每次投递前调用 `agent show` 验证原 ID 对应 chat，再用 `agent send` 排队，不使用 `--now`、终端输入或其他会话。接收成功不表示模型已经读完。消息内容仅含固定展示说明和结构化卡片；模型正文、审查意见、进程凭据与文件路径不进入卡片。

如果原会话不匹配、已关闭、目标是终端或 API 不可用，消息保留在 SQLite，不自动改投或重发。启动回执中 `progress.warning` 为 unbound 时只做本机查询。用 `node "<技能目录>/scripts/progress.mjs" events "<root>"` 检查记录。launch 表示首卡随命令返回，local 供本机读取，queued 等待发送，accepted 表示 Orca 已接收，unbound 表示未绑定原会话，failed 表示未能确认成功。调度器异常退出时无法主动投递，此时手动查询可检测已消失的进程。

### Claude Code

若有 [Monitor](https://code.claude.com/docs/en/scheduled-tasks)，启动一次下列监视命令，把占位符替换成绝对路径和启动回执的序号。每一行是一个 JSON 事件，解析后展示 card 内容。监听进程只读 SQLite，没有事件就没有输出。遇到暂停、人工接管、中断或完成会退出。

```text
node --no-warnings "<技能目录>/scripts/progress.mjs" watch "<root>" <已展示序号>
```

重新连接时从最后已展示的 seq 继续。若不可用且支持 /loop，按配置间隔执行下节的 poll 协议，终态取消对应计划。不要同时使用 watch 和 poll。

### ZCode 普通会话

通过[会话定时任务](https://zcode.z.ai/cn/docs/automations)工具在**当前会话**创建关联任务，记录其 ID。先查询同一工作区的已有订阅，避免重复创建。使用下面的指令模板，先替换间隔、路径和变更名。设置有限执行次数作为兜底（例如最多一天），不要另开一个普通对话代替关联任务。

> 每隔 <间隔> 分钟在此会话检查独立流水线 <change>。只运行 `node --no-warnings "<技能目录>/scripts/progress.mjs" poll "<root>"`。解析单个 JSON。events 非空时只用 Markdown 展示最后一条的 card，空时不重复发卡。stop 为 true 时停止本次订阅，取消或暂停对应定时任务。命令失败时说明未能读取，不操作流水线。

poll 使用该 worktree 共用的消费游标，合并两次检查之间的多次更新，每条至多取一次；不要让多个会话竞争同一游标。对账、暂停和结束等事件立即记录，ZCode 在下次定时执行时才会看到，不能承诺实时到达。宿主可能仍展示定时执行记录。归档原会话后其定时任务会暂停。显式恢复调度器后重新建立已停止的订阅。

## 配置与边界

- 省略整个 `progress` 或设 `enabled: false` 不启用自动通知。不要更改正在执行或待恢复的计划摘要。只读 card 仍可用。
- `intervalMinutes` 为 1–200 的整数，默认 10。`skipUnchanged` 默认 true，耗时变化不会触发汇总。设为 false 可按间隔发送心跳。调度器在检查点与运行中的定时检查时判断是否到期。
- `notifyOnStageChange` 默认 true。规格、实施、回归、双审、交付之间切换立即产生事件，同一阶段内的任务合并汇总。修复后重新回归或双审会产生新的阶段更新。
- `notifyOnBlocked` 默认 true，覆盖暂停、接管、超出修复上限和需人工合回。`notifyOnCompleted` 默认 true。终态结束自动汇总。任务验收 100% 只代表计划任务已通过，交付结果单独查看。
- 仅在主会话或宿主提供的监听工具中读取通知。原始调度状态、任务进度、测试记录和交付结果仍以 SQLite 的 run 与 attempts 为准。
