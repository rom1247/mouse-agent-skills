# Pipeline 4.7 候选版验证记录

2026-12-23 · 仓库版本 4.7.0-rc.1。协议格式 4.7.0。正式发布待真实闲时验证。对应[设计](openspec-pipeline-4.7-design.md)和[门禁操作协议](../skills/openspec-pipeline/references/gates.md)。

## 本地范围

| 工作项 | 已接入 | 仍需注意 |
|---|---|---|
| A0 | desktop、facts、卡片、保留树 summary 展示断点、复核阶段及恢复提示。主区移动、环境风险、缺门禁分别诊断 | 静态扫描仅识别部分私网配置，动态注入、DNS、挂载和业务授权需人工核实。各命令错误输出详略仍有差异 |
| A1 | Java 测试短名按全仓测试源码解析，包含未跟踪文件。定向、全量与验收共享身份 | 源码索引按包名与 Java 文件名定位，真实方法及行数靠报告核实。动态生成、非标准源码目录、同名跨模块不自动消歧 |
| A2 | 登记任务采用独立证据文件。gate 分步写入，advance 复核，deliver 再核查。卡片与事件区分已核验和记录阶段 | 独立派发 ID 和审查内容仍需主代理核实。旧版未登记树走兼容协议 |
| B | 两轮白名单修复、断点重放、断言差异、受影响复测和失效重验，受限继承 A | 断言提示基于行哈希，无法判定语义等价，需要独立阅读 diff |
| C | 受管隔离基线、逐例存量失败与跳过对照，检查环境、覆盖、报告及基线归属 | 仅支持符合条件的 Maven 工程。无法确认隔离或缺少基线证明时继续阻塞 |
| C2 | 只读预检，独立候选，最多两代，重新取证后 ff-only。测试覆盖同文件不同区块、冲突、目标反复前进和中断恢复 | 更新基线后统一重做双审，尚未按低风险分级复用旧审查。保留原树及历史候选，活动候选清理成功不代表旧树已删除 |
| D / E | 绑定宿主和会话、路径规范化、构建清单及诊断、派发统计、异常集合、上下文定位、重复命令及断言差异 | 未受管命令不纳入回执，重叠时间不相加。缺少独立计时的工具等待不从总耗时推算 |
| F | 本地测试、历史回放、比较脚本和候选版说明 | 尚缺固定条件的两版本真实 ZCode 闲时对照，未全局安装或发布 |

## 历史只读回放

原始 4.6 回执和明确确认的 ZCode 主会话及直接子会话，排除标题生成。按原回执计数，未用历史结果为新任务登记门禁。

| 任务 | 受管回执 | 冷全量 | 请求 | 非缓存输入 | 观察 |
|---|---:|---:|---:|---:|---|
| Tag | 35 | 4 | 605 | 1,273,434 | 8 份 red-mismatch 在显式断言集合下均通过行数与异常匹配，业务原因仍需复核 |
| JWT | 24 | 1 | 232 | 670,333 | 修复后源码已变化，之前全量不足以交付 |
| Tablet | 39 | 0 | 385 | 1,306,695 | 11 个方法在末次回执覆盖，仍缺最终冷全量 |
| Signature | 33 | 3 | 684 | 1,653,346 | 末次回执的 31 个方法身份问题全部消除。历史跳过未取得实际基线证明 |

Signature 历史公共事件文件缺失。表中用量由已确认 ID 单独复算，正常登记仍返回 session-outside-run。B1 派发窗口含子代理 212 次和主代理 17 次请求，整个主会话 181 次。该窗口累计模型用时 2,109,998 ms，脚本排障读取匹配 31 次。不能据此推算可节省的墙钟时间。

Tablet 原始 c7a3bcf 到 769c171 的 Git 隔离模拟见[设计记录](openspec-pipeline-4.7-design.md#c2-目标分支前进后自动更新基线并快进合回)。本轮未对业务仓库执行合回、清理或共享服务测试。

## 复现

Windows 本地整套 Node 回归通过 155 项，失败和跳过均为 0。另加的旧断点导入用例单独通过，补充派发统计断言后单独复测通过。Python 6 项全部通过。脚本语法与 git diff --check 通过。四技能候选包共 60 个文件，解压逐文件比对一致，空样本检查正确返回四个缺失项目。

在仓库根目录执行，使用 Node 24、Git、Python 3 和 PowerShell。

~~~powershell
node --test --test-concurrency=4 tests/openspec-pipeline/*.test.mjs tests/test-environment/*.test.mjs
python -B -m unittest discover -s tests/maven-mirror-switch -p "test*.py"
~~~

临时仓库使用真实 Git、模拟的 OpenSpec 校验器和受管 Maven 夹具。覆盖从存量跳过对照到快进、归档和回收，以及篡改、旧基线、过期 XML、断言变化和未知文件保留。不能替代真实项目完整构建。

## 真实闲时对照

在隔离副本分别安装对应版 Pipeline、Pre-apply、maven-mirror-switch 及同版配套技能。保留旧断点和证据副本，禁止让旧版改写已升级断点。每案每版本至少三次，原始失败样本也保留。实际提交闲时任务需用 ZCode 宿主。汇总已核实样本为 UTF-8 JSON 数组，每项如下，数值仅演示格式。

~~~json
{"source":"zcode-off-peak","sample":"unique-id","project":"Tag","version":"4.7","scenario":"deliverable","outcome":"merged","base":"commit","spec":"digest","model":"model-id","scope":"test-scope","environment":"fingerprint","wallMs":100,"queueMs":5,"reviewMs":50,"finalReviewMs":70,"deliveryMs":90,"requests":10,"uncached":200,"retries":0}
~~~

project 取 Tag、JWT、Tablet、Signature，version 取 4.6 或 4.7。预期阻塞组用 scenario=blocked，outcome 取 blocked、failed 或 merged，阻塞时填写 reason。缺时长保留 null。运行 `Get-Content -Raw -Encoding utf8 samples.json | node skills/openspec-pipeline/scripts/benchmark.mjs`。逐组输出原始值、中位数与范围，missing 非空时退出 1。仅 delivered 统计完整合回样本。coverageComplete 只代表样本覆盖，安全门禁、环境真实性和交付证据需另行核实。
