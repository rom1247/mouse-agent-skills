# 原生执行协议（Codex、ZCode、Claude Code 与 Orca）

下文 S 代表技能 scripts 的绝对目录，NAME 代表 change。Node.js 22.20+。ZCode 创建闲时任务时写完整指令 `$openspec-pipeline NAME --mode idle`。只有客户端队列选择闲时通道。闲时始终前台串行，包括审查 A、B，不启动外部模型、后台命令或监控。普通默认可并行审查。两者均默认安全合回。权限不足不提权。超时后以相同项目和变更新建任务，主动追加消息可能按普通会话计费。见 [闲时任务](https://zcode.z.ai/cn/docs/idle-time-tasks)。

## 只读预检

在主目录或目标树执行 `node S/desktop.mjs NAME normal|idle [--no-merge]`。按实际模式二选一。脚本不推断宿主。只查状态不写入、不启动执行。保留策略跨会话有效。旧 requireDelivery=true 或 delivery.authorized=false 视为既有保留要求，仅用户明确要求普通接手交付时传 --deliver 并同步清除旧保留标志。不得自动覆盖明确禁合回的约束。旧 mode=idle 本身不决定新策略。

- 只允许单一写入者。检查上次主代理、子代理、构建进程和对应 worktree 已停止。预检不持有执行锁。SQLite、路径异常、未知 HEAD、损坏状态、两份未归属修改时停止核查。
- prepare-worktree 按主文 2.0 仅建一次，分支 pipeline/NAME，先同步并校验未提交产物。主目录存在历史断点时保留原阶段和轮次。不要复制凭据。主工作区中的未提交文件不能擅自删除或覆盖。
- reconcile 核实 inFlight、diff、勾选和真实测试，优先补未验项。revalidate 对比摘要，按影响回退至规格对账或受影响批次并复验。不能直接更新指纹放行。旧格式没有批次映射时先核清再迁移。
- await-confirmation 等待用户已指定的规格卡点放行。resolve-blocker 仅在阻塞已解决且轮数允许时恢复。done 只报告，核对历史提交。检测到提交通知或 deliveryCheckpoint 时先核验实际提交树、父提交、主分支和工作区，已合回只补记结果，提交未合回按下文恢复，不重复提交。

## 隔离更新

每次正式启动、批次收口和交付前重读 desktop 与 facts。仅查询保持只读。保留策略、固定基线（fixedBase=true）、无 runId 和交付恢复不得自动更新。先结束在途写入并核对检查点。若 action=refresh-base 或 refresh.eligible=true，由主代理在主区运行 `node S/finalize.mjs refresh-base RUN_ID`。若只有 BASE_CHANGED 且尚未登记文件清单，脚本只接收已映射文件和本变更规格。遇 refresh-scope 逐项核对实际改动和授权范围，确认后登记 deliveryFiles 再试，禁止直接照抄未列文件。

1. 仅 action=review-spec 才切到返回的 root、branch。原树保留只读，不能复用其回执。若返回 blocked、错误或冲突路径，保留现场并报告。每次运行最多更新两次，不重置修复轮次。闲时不弹窗、不等待用户，不清理原树或主区文件。
2. 对照 upstream、overlap、files 检查上游接口、配置、测试和规格，完成独立规格对账。以下登记命令均在新树运行，用当前 desktop.digest，发送 JSON 至 `node S/native.mjs candidate-gate NAME -` 的标准输入。先登记 `{"gate":"spec","digest":"…","evidence":"对账依据"}`。脚本重跑严格校验。重新登记 criteria、环境和验证证据，核对已完成批次后续跑剩余任务。
3. 编码结束和每轮修复后，以新摘要依次登记 strict、regression、reviewA、reviewB。strict 示例为 `{"gate":"strict","digest":"…"}`。Maven 项目先做受影响行为复测、受管冷全量及 cold-check，再登记 regression。非 Maven 项目另传实际回归 evidence。首版对新候选统一重新双审，分别提交 `{"gate":"reviewA","digest":"…","passed":true,"dispatch":"独立派发 ID","evidence":"审查范围与结论"}`。禁止自行补写阶段和四门。任何门失败不得推进。
4. 重新生成报告与精确交付清单，继续从主区按原 runId 执行 finalize deliver。该入口检测到目标前进时也会准备候选。返回 review-spec 时从第 1 步继续，返回 refresh-base 时重新预检并按剩余额度执行。只有 deliveryStatus=MERGED 才表示合回成功。存在 deliveryCheckpoint 时只走下方恢复协议。status.history 列出保留的旧树。交付后的清理状态仅涵盖最终候选，原树仍含未提交文件，须单列报告。

## 4.1 隔离准备和交付恢复

默认 Pre-apply 已建树，读到 specCheckpoint 按 action 续接，不再 bind。首次实施时写入真实 mode 和策略，保留旧限制。preparingSpecs 仍在时先确认准备进程已结束，未通过对账不进入编码。首次派发前和停止时展示 deliveryBlockers、nextSteps 和上次 stopReason。只在受控更新时保存 observedAt 和现场交付状态。运行结束、保留交付和已合回分别报告。

recover-delivery 时只读核对 facts、暂存树、父提交、四门禁和策略。禁止重写已暂存的报告、重新准备基线或创建第二次提交。无阻塞时登记树从主区重跑 `node S/finalize.mjs deliver RUN_ID`，无登记的旧树在目标树重跑 `node S/native.mjs deliver NAME`，脚本在锁内验证 prepared 或 committed，主区已快进时只补终态。无法证明现场一致则保留，报告实际差异。恢复建议仅引用脚本 nextSteps，禁止建议直接 merge 或先在主区提交再直接重试。

Maven 预检会核验显式环境变量 PIPELINE_ZCODE_SESSION_ID 或 ZCODE_SESSION_ID，不能假定宿主一定提供。归档后在主区执行 `node S/finalize.mjs summary RUN_ID [SESSION_ID ...]`。只按已核验会话摘要刷新，旧档可明确提供 ID，需与运行事件重合。snapshot 表示归档快照，宿主尚未结束时 wallMs 可能为空。ZCode 闲时启动与续跑时，如宿主明确给出本次 ID，执行 `node S/native.mjs session NAME SESSION_ID`，校验通过后自动去重登记到 hostSessionIds。禁按时间或提示词猜测归属。缺 ID 或宿主数据不兼容时记录返回原因，可在结束后显式传入确认过的 ID 只读补查。报告时用 `node S/native.mjs metrics NAME [SESSION_ID ...]`，只读本机任务索引、用量和工具统计。按事件时刻归入最近记录的 phase，阶段缺失时注明估算口径。仅返回聚合数据，未结束时最终墙钟可在结束后复查。未提供、无法核实、非闲时或宿主数据不兼容则标不可用，不推断账单。合回耗时仅在终态且有完成事件时列出。报告标明 asOf 截止时间。modelMs 为累计请求耗时，longestMs 为最长请求。coding 限定派发期间的子代理，matchedReads 仅表示路径重合，repeatedLineChars 按路径、行号与相同文本估算，未定位字符及 Bash 涉及 Java 的输出单列。

## 文档断点交接

仅当 desktop 返回 preApply=true 时使用。主目录的 REVIEW_PASSED 是待核验凭据，不能直接编码。

1. prepare-worktree 时按主文 2.0 在当前主分支 HEAD 建树一次。bind-pre-apply 表示树已存在，直接复用。只同步目标文档、变更元数据及允许的本地配置，保留原件，**不复制 workflow-state.json**，不覆盖两边独立的修改。先绑定再接力。
2. 在目标树根运行 `node S/pre-apply.mjs bind NAME normal|idle [--no-merge] [--pause-after-spec]`，按实际模式与用户选项传参。脚本核对两边的变更文件、项目配置、分支、Git 基线和审查前的 SHA-256，完整时重跑严格校验。成功后断点转入树内，保留已用轮数并建立工作区 digest。sync-required 时先查明差异，不能拿不完整副本回退或放行。其他失败保留现场，禁止用 INIT 覆盖。
3. 再跑 desktop，按实际 action 恢复。apply 跳过收口、生成和对账，await-confirmation 保留确认点。review-spec 按 preApplyReceipt.changed 定位受影响的传递链，探索、项目规则或代码基线变化时完整对账。plan 先补缺再严格校验和对账。完成主文 Stage 0 的环境准备与索引，不跳过实施和交付门禁。
4. 主目录未提交的原件会阻止安全合回。不要自动清理、暂存或提交它们。希望自动交付时，可由用户在启动前单独提交已审文档，排除 workflow-state.json。只提交内容不变的本次文档可以复用对账。

## 原子检查点与卡片

- 仅主代理在目标树写 workflow-state.json，同目录临时文件原子替换，保留未知字段。维护 mode、modeSource、requireDelivery（预检返回）、deliveryPolicy（review 或 ff-only）、startedAt/updatedAt（毫秒）、executionStatus（PREPARING、RUNNING、PAUSED、BLOCKED、INTERRUPTED、FINISHED）、stopReason 和业务 phase。不要仅凭 APPLYING 宣称仍在运行。
- 编码用 [原生检查点](context.md#原生检查点)。仅主代理写 workflow-state.json，子代理 note 仅记录线索。登记任务的门禁和修复由[4.7 原生协议](gates.md)维护，禁止手写 inFlight、门禁或轮次。每位审查员结束即保存。异常退出按 reconcile 恢复。
- 事件点执行 `node S/native.mjs event NAME start|resume|batch|stage|decision|test|pause|finish`（每次一个事件）。metrics 填本事件可核实的 elapsedMs、passed、failed、baseline、mavenMs、mavenRuns、inputTokens、outputTokens，不明则省略，勿重复累加。按返回 log 路径汇总报告。决策证据另存本地报告。
- 用 `node S/native.mjs card NAME brief|standard|detail` 渲染，直接展示返回的 markdown。启动与阶段切换 standard，每次派发验收后 brief，暂停/交付 detail。说明任务勾选和已验收的区别。显示实际恢复安排、待办和报告链接。避免重复工具日志。CLI 使用 progress.mjs，Web 看板仍只读 SQLite。

## 只读事实

`node S/native.mjs facts NAME` 在目标树读取主分支、基线差异、脏文件数、重叠、未列和多列文件、实际暂存数、记录的交付步骤、最近验收摘要和待核实记录。未填 deliveryFiles 时 unlisted 是候选，逐一核实范围。builds 汇总本树有效回执数、累计毫秒、失败次数和相同源码/命令/工具链的再次执行次数（含必要复验）。不含无回执命令，不能据此推断浪费。closedDispatches 统计新版收口次数（含部分挂起），lastDispatch 区分已验与挂起，deferredGroups 列未验组。报告标明统计范围，活动时长使用宿主会话起止区间并集，不把跨票据等待或嵌套子代理重复累加。

## 交付协议

1. 预检 handoff 或 --no-merge 只留报告、树和 CODE_REVIEW_PASSED，记录 review 策略。delivery-checks 才可继续。核对用户范围、测试、审查、修复、挂起、当前文件及已确认豁免。未完成任务回实施阶段。
2. 登记任务由 gate 写入四门，交付前执行 advance 复核。旧树无登记时保留旧版证据和交付策略，缺证据先补验。指纹变化须复验或按验证规则证明同等覆盖，记录依据。报告不参与摘要。逐门记录证据来源（命令和回执或审查结论、范围、时刻）与核验时摘要，切勿用当前 digest 批量补齐。regression 引用最后一次有效回执，报告和状态共用该来源。以 deliveryFiles 精确列出本次全部待交付文件含报告，禁止状态、本地配置及无关修改。
3. 再取 facts，同时报告所有已发现阻塞。主区未提交与基线移动分开处理，禁止承诺清理或提交后一定能直接合回。核实解除后再清对应 blocker。只有 recordedStep 真实存在且 Git 现场吻合才写 prepared 或 committed。未列文件逐一核实，禁止直接把 unlisted 当白名单。无阻塞时停止所有子代理和构建，退出待删除目录，登记树从主区执行 `node S/finalize.mjs deliver RUN_ID`。无登记的旧树从目标树根执行 `node S/native.mjs deliver NAME`。共享仓库锁、主分支及基线、干净主目录、范围、检查点、正常提交钩子、提交树和 ff-only 均通过后才报告成功。不自动 push、rebase、强制解锁或绕过脚本。delivery-busy 时等待现有交付结束后重新核查，遗留锁须先核实所有者。其他错误保留现场和明确原因。
4. 登记树由 finalize 写 finish 和清理事件，按下文检查终态。无登记的旧树返回 merged 后记录 finish 事件和终卡，保留工作树。禁止通过手动删除绕过检查。SQLite 树保留审计记录。

## 4.3 原生验证

遵循 [Maven 行为验证](maven.md)。中断恢复时先核实无遗留构建，再用 environment NAME status 和 recover。暂停、退出前 cleanup。最终冷启动全量通过后完成 cold-check 再交付。facts 的 builds.timings 按回执汇总，启动、迁移和 Spring 耗时有重叠，禁止直接相加。

## 4.4 原生工作树回收

所有 finalize 命令从主工作区根目录执行。RUN_ID 取 pre-apply prepare、desktop 或 finalize create 返回的 runId。原生新树默认回收，要求保留时在 prepare、create 或首次 deliver 追加 `--keep-worktree`。暂停或禁止合回仍遵守原政策。只查状态不触发恢复。

| 命令（前缀 `node S/finalize.mjs`） | 用途 |
|---|---|
| audit | 只读盘点登记运行与旧树。旧树 preview 是源数据统计，无删除授权 |
| plan RUN_ID | 只读检查当前清理条件，不承诺执行时仍满足 |
| deliver RUN_ID | 调用原交付门禁，核实快进后归档和回收 |
| status RUN_ID | 查看 deliveryStatus、cleanupStatus、step 和 reason |
| resume RUN_ID | 仅继续已合回任务的收尾，树已移除时只复核归档、分支和事件 |
| report RUN_ID | 校验归档后读取任务、构建、耗时和门禁摘要 |

MERGED 与 CLEANED 分开展示。HELD 保留树。PENDING 或上次异常中断的 RUNNING 先确认无写入再 resume。BLOCKED（执行退出码 2）按 reason 报告，解除阻塞后 resume，禁止重跑业务。恢复期间仓库交付锁若遗留，须先验证所有者，禁止强解锁。若断点在已核验快进之前，仍按 recover-delivery 处理。命令失败后先查 status 和 Git 实况。

归档在 Git 公共目录 pipeline-runs/RUN_ID/archive 下，保存结构化摘要、事件、工作记录和文件哈希。原始日志、XML、自由文本和密钥不随归档保留。需要完整原文时在交付前明确 --keep-worktree。清理时要求可核实本地 Docker 挂载和分支引用日志，无关文件、未知构建产物、链接、子模块或无法核验时保留。不要设置常驻后台回收。原生脚本锁只约束协作进程，主代理须确认编辑器、其他进程和外部代理均已停止写入。
