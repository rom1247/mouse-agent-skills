# 原生执行协议（ZCode、Claude Code 与 Orca）

下文 S 代表技能 scripts 的绝对目录，NAME 代表 change。Node.js 22.20+。ZCode 创建闲时任务时写完整指令 `$openspec-pipeline NAME --mode idle`。只有客户端队列选择闲时通道。闲时始终前台串行，包括审查 A、B，不启动外部模型、后台命令或监控。普通默认可并行审查。两者均默认安全合回。权限不足不提权。超时后以相同项目和变更新建任务，主动追加消息可能按普通会话计费。见 [闲时任务](https://zcode.z.ai/cn/docs/idle-time-tasks)。

## 只读预检

在主目录或目标树执行 `node S/desktop.mjs NAME normal|idle [--no-merge]`。按实际模式二选一。脚本不推断宿主。只查状态不写入、不启动执行。保留策略跨会话有效。旧 requireDelivery=true 或 delivery.authorized=false 视为既有保留要求，仅用户明确要求普通接手交付时传 --deliver 并同步清除旧保留标志。不得自动覆盖明确禁合回的约束。旧 mode=idle 本身不决定新策略。

- 只允许单一写入者。检查上次主代理、子代理、构建进程和对应 worktree 已停止。预检不持有执行锁。SQLite、路径异常、未知 HEAD、损坏状态、两份未归属修改时停止核查。
- prepare-worktree 按主文 2.0 仅建一次，分支 pipeline/NAME，先同步并校验未提交产物。主目录存在历史断点时保留原阶段和轮次。不要复制凭据。主工作区中的未提交文件不能擅自删除或覆盖。
- reconcile 核实 inFlight、diff、勾选和真实测试，优先补未验项。revalidate 对比摘要，按影响回退至规格对账或受影响批次并复验。不能直接更新指纹放行。旧格式没有批次映射时先核清再迁移。
- await-confirmation 等待用户已指定的规格卡点放行。resolve-blocker 仅在阻塞已解决且轮数允许时恢复。done 只报告，核对历史提交。检测到提交通知或 deliveryCheckpoint 时先核验实际提交树、父提交、主分支和工作区，已合回只补记结果，提交未合回保留提交并报告，不重复提交。

## 原子检查点与卡片

- 仅主代理在目标树写 workflow-state.json，同目录临时文件原子替换，保留未知字段。维护 mode、modeSource、requireDelivery（预检返回）、deliveryPolicy（review 或 ff-only）、startedAt/updatedAt（毫秒）、executionStatus（PREPARING、RUNNING、PAUSED、BLOCKED、INTERRUPTED、FINISHED）、stopReason 和业务 phase。不要仅凭 APPLYING 宣称仍在运行。
- batches 为稳定批号到任务 ID 数组。每次派发和测试前保存 inFlight（阶段、操作、批号、任务、轮次），保留上次验证的 digest，修复前先计次。返回后检查范围、实际测试和报告。再预检取得新 digest，核实变化属于本次动作，原子写阶段、批次、轮次、摘要并清空 inFlight。每批和每位审查员结束即保存。异常退出可靠下一轮 reconcile。
- 事件点执行 `node S/native.mjs event NAME start|resume|batch|stage|decision|test|pause|finish`（每次一个事件）。metrics 填本事件可核实的 elapsedMs、passed、failed、baseline、mavenMs、mavenRuns、inputTokens、outputTokens，不明则省略，勿重复累加。按返回 log 路径汇总报告。决策证据另存本地报告。
- 用 `node S/native.mjs card NAME brief|standard|detail` 渲染，直接展示返回的 markdown。启动与阶段切换 standard，每批完成 brief，暂停/交付 detail。说明任务勾选和已验收的区别。显示实际恢复安排、待办和报告链接。避免重复工具日志。CLI 使用 progress.mjs，Web 看板仍只读 SQLite。

## 交付协议

1. 预检 handoff 或 --no-merge 只留报告、树和 CODE_REVIEW_PASSED，记录 review 策略。delivery-checks 才可继续。核对用户范围、测试、审查、修复、挂起、当前文件及已确认豁免。未完成任务回实施阶段。
2. 在最终内容上分别记录 gates.strict、gates.regression、gates.reviewA、gates.reviewB，值为各项通过时的 desktop digest，严禁填入未验证的新摘要。指纹变化须复验或按验证规则证明同等覆盖，记录依据。报告不参与摘要。以 deliveryFiles 精确列出本次全部待交付文件含报告，禁止状态、本地配置及无关修改。
3. 从目标树根执行 `node S/native.mjs deliver NAME`。共享仓库锁、主分支及基线、干净主目录、范围、检查点、正常提交钩子、提交树和 ff-only 均通过后才报告成功。不自动 push、rebase、强制解锁或绕过脚本。delivery-busy 时等待现有交付结束后重新核查，遗留锁须先核实所有者。其他错误保留现场和明确原因。
4. 返回 merged 后记录 finish 事件和终卡。先保存本地终态与运行记录，确认无遗留用户文件。仅对本次创建的原生临时树清理自身状态、临时配置，再用 git worktree remove 和 git branch -d。不得强删。不能确保安全就保留。SQLite 树保留审计记录。
