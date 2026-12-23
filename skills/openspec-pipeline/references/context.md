# 原生调度与验收

派发编码或修复时附上活动树、允许修改的文件、行为 ID、受管验证参数和停止条件。只用 verify-behavior 或 maven-brief，回传回执文件名、失败方法和行号。环境异常时保存现场，不得裸跑 mvn、操作主区或手填门禁。修复须由主代理按[门禁协议](gates.md)先登记，子代理不得自行重开批次或复用旧全量。

S 为脚本目录，操作在已核验的目标 worktree 根执行。独立 CLI 不使用本协议。

首次实施或恢复旧断点先看下文「4.2 公共验收与连续派发操作协议」，再按这里的原则组织派发。

## 怎样选择一次派发

1. 运行 `node S/context.mjs` 获取规则、构建和公共类索引。按当前内容核对旧 pipeline-knowledge.md、pipeline-context.md，索引缺项定向查源。增量写入本树 workHistory，旧摘要只作线索。给代理本次任务、关联场景与拍板、路径、已有 API、共享夹具、必要规则、构建入口和验收边界。遵守项目必读项。无须每组重新遍历整个项目。
2. 以业务结果为单位，按依赖排序。共同修改同一核心类、字段签名、锁、调用链或测试夹具的连续工作优先给同一代理，保证修改点与消费者一起迁移。无新调用者的过渡代码在授权范围内当场清理。仅因跨层、测试多、构建重或要保存断点，不另开代理。
3. 对独立模块、上下文退化、真实阻塞或重试换代理。每次返回看实际耗时、失败原因和下个目标。重复读同一批文件或同命令多次构建时，优先合并未启动工作并复用证据，记录变更理由。保护已验和进行中的编号。独立审查保持只读和完整 diff。
4. 示例：组合身份贯穿十几个任务组时，可一次处理存储和缓存，下一次处理注册、证明和补偿，再处理续期与平台验签，按需单独集成验收。每次内部可有多个红绿循环。没有固定组数。

## 原生检查点

- 主代理在 REVIEW_PASSED 或 APPLYING 保存完整 `batches` 映射，如 `{"B1":["1.1","1.2"],"B2":["2.1"]}`。每个数字任务 ID 恰好一次。旧编号保持不变。派发不改变任务内容。desktop 返回 apply 或 resume-batches 才能 begin。
- 主代理 `node S/native.mjs begin NAME B1,B2` 原子保存 inFlight。把两个组及各自证据要求交给同一编码代理。不要在子代理执行中写状态。主代理已保存派发范围，子代理仅在本树改授权文件和写本地记录。
- 子代理完成一组、验证后勾选，再执行 `node S/native.mjs note NAME B1 "API/路径、已验结果和回执名、待接依赖"`，继续 B2 并再 note。单行不超过 1200 字符，不含敏感信息。记录在 Git 管理目录，不等于验收。无需切代理、反复写状态或跑全量。
- 主代理取 `node S/native.mjs facts NAME`、`node S/desktop.mjs NAME idle`（普通用 normal）。reconcile 期间对照 pendingNotes、实际 diff、任务勾选、测试和挂起。核对的是同一份 digest。所有组通过后 `node S/native.mjs checkpoint NAME 已核实的digest`。脚本核对编号、摘要和勾选，原子更新 completedBatches、workHistory，清除 inFlight。它不能代替主代理审查。随后记录 batch 事件。所有任务通过后主代理按状态机转入 APPLIED。
- 中断先核实旧进程已退出。保留 inFlight，读取 pendingNotes 和原任务，按实际 diff 和历史回执只补缺项，在同一 dispatch 下继续 note，勿重新 begin。note 缺失仅在重新核验后补记。摘要变化重新审查。旧版 inFlight 无 dispatch 时按旧协议核实后原子收口，余下未启动组可合并派发。
- 环境部分挂起时主代理先记录 envBlockedTasks（字符串任务 ID），核对本次所有改动和每个完整组，再执行 `node S/native.mjs checkpoint NAME 已核实的digest defer`。只验收有记录、全勾选且无挂起项的组。deferredGroups 保存其余组的任务、勾选和线索。可以 begin 无依赖组。环境恢复并核实后移除相应挂起 ID，再 begin 原组，按返回 resuming 补未验部分、重新 note 和正常验收。仍有未验非环境任务时保持 APPLYING。不得靠清空挂起或补勾绕过验收。

## 最小充分验证

- 以 spec 场景为验收单位，每个场景能追溯到真实断言或项目允许的走查。先查既有覆盖并复用夹具。新增行为先红后绿再重构。同类边界允许时参数化、同阶段合跑。项目要求每红一例或逐项重构时逐项执行，同一代理连续做。机械透传跟随行为验证。不要为已覆盖的场景另建等价测试或自建通用框架。
- 优先运行覆盖当前行为的最小命令。有充分证据时不叠加单例、整类、整组、主代理同命令复跑。任一失败先查明原因再改，保留失败证据。验收须核对逐例结果、实际命令、源码和工具链指纹、环境与外部夹具。缺覆盖、报告覆盖或相关变化才补测。
- 安全、权限、事务、并发、迁移的关键路径由主代理独立复验，尽量一次覆盖。穿透 mock，核对真实落库、副作用、错误语义。修复必跑受影响测试。最终变更必过，存量红基线仅限约定的全量回归。独立 CLI nonce 不复用。

## 4.2 公共验收与连续派发操作协议

以下命令均在已核实的目标树根执行，S 替换成绝对脚本目录。带最后一个 `-` 的命令从标准输入读取一个 UTF-8 JSON 对象，也可把 JSON 作为单个参数传入。不要把输入文件写进交付目录。主代理独占状态写入，子代理在完成各组时只运行 note。示例名称和文件必须换成本项目实际值。

### 1. 核对公共条件

完成 batches 映射后、首次 begin 前执行 `node S/native.mjs criteria NAME -`。对照 tasks 前言、各规格、设计与项目规则，把数字任务之外或跨任务的验收条件逐条登记。独立对账时核实来源。无公共项也传入 items 空数组并在 review 说明核对范围和结论。保留原数字任务和任务总数。新规格用 AC-MIG-01 这类编号标注前言，tasks 内显式 AC 编号缺失时脚本拒绝登记。旧规格不改原文，由主代理提取。

```json
{"review":"核对 tasks 前言、design、spec 和 AGENTS 中的迁移要求","items":[
  {"id":"AC-MIG-01","group":"B1","tasks":["1.1"],"kind":"migration","source":"tasks 前言第 2 段","expected":"保留已有 school 行并通过 validate","from":"4","to":"5","files":["src/main/resources/db/migration/V5__create_course.sql","src/test/java/example/MigrationIT.java"]}
]}
```

group 为条件到期批次，tasks 为该组对应任务。files 列入决定行为的文件与专项测试，之后变更需重新验证。新建文件可在实施前声明。Maven 自动测试用 test，数据库迁移用 migration，项目允许的走查及其他工具链使用 manual 并写明复验步骤和实际证据。不得用走查替代项目规定的自动化测试。每条迁移起点分别列项。旧断点缺清单或来源变化时补对账，保留原派发、挂起、修复轮次。在途工作先 reconcile。来源摘要忽略勾选，更新清单会使旧证明失效。交付断点已冻结的清单不得替换。已完成的历史交付只读。

### 2. 制定派发并查询索引

运行 `node S/native.mjs schedule NAME -`，为每个未完成组列出具体共享写入路径、调用链或夹具标识，以及本组要查询的参考符号。空 shared 表示独立。不要把各组通用的工具或规则当作业务交集。

```json
{"B1":{"shared":["CourseService.save","courseWriteFixture"],"query":["SchoolService#create","IntegrationTestBase"]},
 "B2":{"shared":["CourseService.save"],"query":["SchoolService#update","awaitLockWaits"]},
 "B3":{"shared":["CourseRepository.page"],"query":["SchoolService#page","LikeEscapeUtils"]}}
```

按 batches 顺序，相邻有交集的组默认合并。示例返回 B1,B2 和 B3 两次派发。依赖未就绪的组不可派发，解除挂起后单独恢复。已知必须换代理时为新组添加 split，取 module、capacity、diagnosis、retry 或 blocked，交接说明具体依据。无法确认容量时不猜固定阈值。使用 begin 的 context.matches 传递方法区间、用途和路径，结合 workHistory 传递已验 API 和夹具。首次 begin 之后新建的符号可由 `node S/context.mjs "CourseService#save" awaitLockWaits` 定向刷新。misses、截断、重载或不可靠的解析结果均须查源。索引为本地线索，禁止据此认定已验收。

同一代理连续完成关联组，逐组 note。实际上下文紧张时可在 begin 的组列表后追加 capacity，只派当前计划前缀。派发后出现退化时，先停止写入，复核已完成的连续前缀，确认后续组未动，再执行 `node S/native.mjs checkpoint NAME DIGEST capacity`，剩余组由新代理继续。重新诊断或重试可用 diagnosis 或 retry，不重置重试次数。已部分修改先 reconcile，不可当作未开始。环境挂起仍用 defer。每次 checkpoint 更新本树索引，仅 verified 合回后从已提交内容发布共享快照。索引失效、损坏或发布失败时回退定向查源，禁止重新提交。

### 3. 核实证据

主代理复核用例真实断言和回执后，在 checkpoint 前逐项执行 `node S/native.mjs prove NAME -`。Maven 回执应由本树在登记条件后生成并含本条 files 的当前指纹。使用实际 Surefire 类全名和方法名。

```json
{"id":"AC-MIG-01","actual":"V4 临时库成功升至 V5","from":"4","to":"5","seed":"school id=1","preserved":"原行各字段一致","validated":true,"receipt":"maven-00000000-0000-0000-0000-000000000000.json","method":"example.MigrationIT#upgradeV4"}
```

test 只需 id、actual、receipt、method。manual 需 id、actual、steps。脚本无法证明自然语言结论，主代理和审查 A 各自核对实际业务覆盖。缺项、输入变化或回执失效时用当前有效回执补证，旧回执无方法清单时定向重跑。已有 prepared 或 committed 的现场不得改代码或制造新提交，无法核实则保留断点。facts.acceptance.ready 为 true 且任务均已验收才进入 APPLIED。verify-acceptance 时先处理清单及证据，再次预检，不得直接跳到交付。

## 影响观察

`node S/native.mjs impact NAME` 按基线提交、当前改动和已登记行为给出方法建议。交付时只发布已通过冷回归的结构关联，未变文件沿用旧关联。未知路径、公共配置、迁移或删除建议全量。仅供对照，逐项记录全量额外发现的失败，禁止据此裁剪门禁。
