# 4.7 原生任务门禁

仅适用于已绑定 runId 的原生工作树。在活动树运行 `node S/native.mjs 操作 NAME -`，每次用标准输入提交一个 UTF-8 JSON 对象。S 为技能的 scripts 绝对目录。只读查询、独立 CLI、已经进入 prepared 或 committed 的恢复均不初始化。旧树先看 desktop 和 facts，禁止伪造 runId、重置批次或覆盖历史。升级首次 initialize 会备份原状态，升级后用同版协议续跑。

## 启动和恢复

1. initialize 传 `{"mode":"idle","host":"zcode"}`。仅限已确认 ZCode 闲时任务。普通会话用 normal，host 取 zcode、codex 或 unknown。仅用户明确指定时传 noMerge 或 fixedBase。可加宿主明确提供的 session。执行 `node S/native.mjs event NAME start` 或 resume 后再以 session 命令登记未确认 ID。缺本次事件不猜归属。
2. 执行 `node S/native.mjs facts NAME`。分别报告 recordedPhase、verifiedPhase、blockers、missingGates、nextActions 和 deliveryStatus。优先恢复未结束写入者。主区前进按[隔离更新](zcode-desktop.md#隔离更新)处理。共享服务扫描只覆盖部分显式配置，另核实项目规则、激活配置、环境变量、DNS 和挂载。不能确认隔离时停止构建。闲时需要裁决时写断点、终态卡和报告后退出。
3. 同一代恢复可执行 `node S/native.mjs advance NAME` 复核已有证据。缺证据从首个未验证步骤恢复。没有 spec 记录时需重新核对上游，不能凭旧 phase 认定已通过。重复登记 spec 或 strict 会使后续证据失效。

## 按顺序登记

使用 gate 操作，candidate-gate 为兼容别名。每次取当前 desktop.digest，以下省略号须替换为实值。主代理核验原始证据，报告保留出处、范围、摘要、时刻和结论。脚本保存审查摘要，不能鉴别文字结论真伪。

| 时机 | 输入 |
|---|---|
| 规格独立对账完成，含 Pre-apply 交接 | `{"gate":"spec","digest":"…","evidence":"对账派发及覆盖范围"}` |
| 任务、验收和文档全部完成，无挂起 | `{"gate":"strict","digest":"…"}` |
| 完成回归取证 | `{"gate":"regression","digest":"…","evidence":"非 Maven 项目的命令、范围及结果"}` |
| 每位独立审查员返回后分别登记 | `{"gate":"reviewA","digest":"…","dispatch":"A-1","passed":true,"evidence":"范围及裁决"}`，另一位用 reviewB 和不同派发 ID |

严格校验由 spec 和 strict 各自执行。真实失败填 passed=false。双审后有白名单才进入修复。禁止用重新登记覆盖失败。生成报告并逐项核对 deliveryFiles 后重查 facts、advance 和交付计划。归档、合回和清理分别记录结果。

## 回归及存量差异

主代理、编码和修复子代理均使用[受管 Maven 入口](maven.md)。失败先查 maven-detail、环境和相同命令回执，不得裸跑 mvn 兜底。兼容性测试在受管测试中执行，额外产物置于本次独占临时目录，不得认领整个 target。主代理在最终摘要执行 `node S/native.mjs maven-brief NAME --intent=regression test`，全绿运行 `node S/native.mjs cold-check NAME maven-UUID.json`。禁止用 test-compile 或定向通过替代全量。

出现失败或跳过时先审查必跑范围、外部依赖和基线环境。确认两个树都可安全隔离运行后提交 baseline 操作，如 `{"receipt":"maven-UUID.json","isolated":true,"scopeReview":"映射之外的调用链复核依据","affected":["app.OtherIT#case1"]}`。无额外方法时传空数组。脚本自动创建分离的基线树并执行对照，核对工具链、命令、逐例签名、计数和必跑集，成功写入 baseline-diff 后才可登记 regression。zeroSkipped 为真时不允许跳过。失败保留诊断，禁止手改回执或删除未核验树。新基线或新摘要须重验。

## 修复与复审

1. repair-begin 传 `{"dispatch":"fix-1","files":["src/main/java/app/Order.java"],"reason":"已复核的缺陷"}`。派发前计次，同 ID 恢复，最多两轮。
2. repair-check 传 `{"dispatch":"fix-1"}` 查看变化和断言行哈希差异。审查员核对完整 diff、断言语义和遗漏风险，哈希仅用于定位。不得擅改验收口径。
3. 受影响测试通过后 repair-close 传 `{"dispatch":"fix-1","digest":"…","receipt":"maven-UUID.json","reviewer":"independent-A","assertionReview":"复核依据","evidence":"复测结论"}`。断言变化必须由独立人员复核，非 Maven 用实际 evidence。
4. 重做 strict、回归取证、regression 和复审。仅原 A 通过且改动限已映射的既有生产 Java 文件、无断言风险、验收口径不变时，B 可在通过时显式传 inheritA=true 和 equivalence 说明。被拒绝就补 A，换基线统一重新双审。

每次派发结束检查 metrics.byDispatch、facts.builds.repeatedCommands 和未完成证据。接近宿主已知上下文上限时在批次边界交接剩余任务、版本和证据索引。无可靠上限时仅提示，不按固定请求数拆分。
