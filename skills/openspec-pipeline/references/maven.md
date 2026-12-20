# Maven 预检与复跑

S 为 openspec-pipeline/scripts 绝对目录。与 maven-mirror-switch 2.0 并列安装，使用 Python 3.9+。仅在已授权的隔离 worktree 根执行。只查状态、文档准备和非 Maven 项目不执行。项目明确要求不同工具链、Wrapper、专用配置或特殊生命周期时遵守项目要求，验证等价离线入口和超时保护，记录差异。

1. 读取 AGENTS.md 与 POM，设置当前进程 JAVA_HOME、PATH，核对 mvn -v。启动及续跑在原生断点就绪后、测试基线前运行 `node S/native.mjs maven-init NAME`。存在 git-commit-id 插件兼容问题时加 `--skip-git`。项目允许私服补齐且确认 Nexus 路由可信时可加 `--recover`。不更改镜像、IDE 或全局设置。预检会运行 test -DskipTests，先确认项目允许该生命周期。
2. 展示 standard 卡片。buildEnvironment 保存配置模式、工具链、路由样本、探测、耗时和离线验证结果。网络异常但离线成功可继续。dependency 缺依赖，timeout 需定位等待点，compile 允许离线修复后重验，build 需排查插件，不得把业务代码编译错误当成环境挂起。离线预检限时 300 秒，联网补齐限时 120 秒，同一故障只恢复一次。失败记录原因和恢复条件，保持原有断点及已用轮数，禁止盲重试。
3. 给每个编码、复验、回归和修复任务传递相同的 JAVA_HOME、PATH、worktree 和完整命令。统一执行 `node S/native.mjs maven-brief NAME test -Dtest=ClassA,ClassB`，单例可用 ClassA#method，编译用 test-compile。诊断也不得裸跑 mvn，包括 dependency:build-classpath。优先查已有日志、依赖索引或已有测试，超出受控命令范围时报告缺口。兼容的同阶段用例合并运行，保留红绿边界及必要独立复验。默认单次限时 20 分钟，项目要求更长时在 test 前加 `--timeout=秒数`，上限 7200。构建入口固定离线，参数不支持时不要绕过门禁。
4. 配置、工具链或根 POM 变化后重新预检。新依赖缺失时按第 2 步处理。不得持续回退联网。执行完整命令，禁止追加 tail、grep、head 或吞退出码。stdout 只有 JSON，精简回执保留原始退出码和完整回执文件名。旧 maven 命令仍返回完整路径。启动子代理前保存 inFlight。测试结束后脚本直接写入本树 Git 管理目录的 maven-*.json，记录源码指纹、命令摘要、耗时、退出码、变化的 Surefire XML 路径和摘要。报告内容可能含敏感信息，不上传。
5. 同命令重跑前，有对应回执时用 `node S/native.mjs maven-check NAME maven-UUID.json test -Dtest=ClassA,ClassB`（仅回执文件名和原构建参数）。candidate 只核对上次预检指纹、源码、参数、无跳过的成功摘要及 XML 哈希。旧回执无参数摘要时保守返回 false。true 仍需主代理核实当前环境、逐例覆盖和外部依赖，禁止据此跳过独立验证。
6. 中断后按 reconcile 核对本次命令、指纹、逐例 XML、勾选和 diff。lastSummary 仅为最后一组统计。报告被覆盖、输入不一致、证据不完整或安全相关独立复验未满足时重跑。回执不能直接推进阶段或代替独立 CLI nonce。

## 4.1 失败诊断

在 NAME 后、超时和 Maven 参数前声明 `--intent=red|green|mutation|regression`，未声明为 unknown。红相可追加 `--expect=包名.类名#方法名@异常全名`（整项加引号）。仅预声明且单个断言失败与用例和异常精确匹配时标记 expected-red，仍须核对预期业务原因。编译错误、意外通过、变异验证和历史未知项分开报告。不要把非零退出一律算作红相。

失败先看 diagnostic。仅证据不足时运行 `node S/native.mjs maven-detail NAME maven-UUID.json` 获取已保存诊断与审计字段。旧回执只回看同名本地日志。仍缺信息才定向读取原日志，检索为空时换证据源，不循环猜关键词。原日志可能敏感，禁止整段转发。facts 的 dispatches 是回执统计，不能替代源码、用例、环境和 XML 校验。maven-check 不传 intent、expect 或展示参数。
