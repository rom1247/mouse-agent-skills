# Pipeline 4.5 升级方案与验证

2026-12-21。首批交付项目探测、初始化和运行前检查。主代理调度、行为验证和宿主统计分开验收。

## 为什么先做环境接入

Book 的 ZCode 闲时任务在已完成规格对账后启动。宿主运行 72 分 22 秒，24 次 Maven 累计 633.9 秒，全部冷启动。日志匹配到 MySQL 启动 30 次、Spring 启动 25 次。4.4 的自动合回与工作树回收均成功。项目缺少适配清单和接收租约的测试基类，单独更新技能无法让 Java 测试使用外部数据源。

## 本次实施范围

| 技能 | 版本 | 交付与验收 |
|---|---|---|
| test-environment | 1.1 | 项目 detect、plan、apply、verify。识别 Maven、Gradle、Spring Boot 和七类中间件的文件证据。适配已知的 Spring Boot + Maven + MySQL 8 结构，生成测试清单，二次应用零变更 |
| openspec-bootstrap | 2.1 | 发现同根安装的项目适配脚本后，在 plan 展示变化，apply 自动接入，verify 返回当前状态。无适配脚本仍能配置 OpenSpec |
| openspec-pipeline | 4.5 | Maven 预检展示适配状态。托管配置与实际结构不符时定向构建回到冷路径。修复相对工作目录下的 invalid-spec-path，保留符号链接检查。业务任务不得自行修补全局技能 |

### 项目首次接入

安装三个技能后，Bootstrap apply 会运行项目适配。已有工程只需要测试环境时，在技能仓库执行以下命令。全局安装时将脚本路径替换为安装目录的绝对路径。

```powershell
node skills/test-environment/scripts/project.mjs plan ../mouse-test
node skills/test-environment/scripts/project.mjs apply ../mouse-test
node skills/test-environment/scripts/project.mjs verify ../mouse-test
```

将清单与测试改动一起纳入项目基线，新建工作树才会继承。安装技能不会遍历电脑上的仓库。业务 Pipeline 的预检只读，避免在业务变更冻结后增加范围外文件。已有手写清单保留原协议，自动适配器不接管。

### 状态与隔离

- READY 表示托管清单、测试集合、基类摘要匹配。Docker 可用性和业务断言另验。
- AUTO_ADAPTABLE 表示计划内可写。apply 写测试文件后才发布项目清单，失败时尝试恢复已写入文件。
- REVIEW_REQUIRED 表示有混合依赖、自定义生命周期、手工清单或基类漂移等情况。保留现状。UNSUPPORTED 表示当前未匹配到支持的技术栈。
- 静态线索来自依赖、测试源码、资源文件和 Compose，输出文件名，不输出凭据。只凭依赖无法确认测试真的需要该服务。暂不解析 Maven 有效 POM、外部配置或任意 Java 代码。
- 支持直接继承标准测试基类的测试。单独启动迁移容器的类保持冷启动。观察账号只读锁信息，按持锁连接及库过滤。时间夹具用当前数据库连接。无租约时用原有 Testcontainers。任务结束清理专属资源，最终全量强制冷启动。
- Redis、PostgreSQL、MongoDB、RabbitMQ、Kafka、Elasticsearch 只提供探测线索。已有手工 Redis ACL 适配可继续使用。新 Provider 需要独立验证隔离、故障恢复及普通 Maven 回退，再开放自动写入。

## 验证记录

在包含 Book 的 mouse-test 1e4e073 隔离工作树以 JDK 21、Maven 3.9.9 离线和本地 mysql:8 验证。自动适配基类和三个 HTTP 测试文件，登记 6 类，排除 BookRepositoryIT、SchoolRepositoryIT。用环境管理器在同一实例分配两次独立租约，分别运行 2 例、206 例，全部通过。释放租约并清理后，独立 Maven 全量 272 例通过、零跳过，47.698 秒。两组测试范围不同，不计算提速比例。另有不同包名与基类名的合成项目验证 Bootstrap 接入和重复执行。尚未重跑整轮 ZCode 闲时任务。

## 后续升级顺序

| 优先级 | 技能与问题 | 下一步及验收方式 |
|---|---|---|
| P1 | openspec-pipeline 主代理 115 次请求，峰值 217K | 为 criteria、schedule、behaviors、ruling 提供结构化校验错误和示例，减少读取脚本。相同规格至少三轮对照，观察主代理请求和非缓存输入 |
| P1 | openspec-pre-apply、openspec-pipeline 行为映射 | 上游预填行为、夹具、参数行数及可预期失败，编码优先 verify-behavior。多行红相按声明逐行对账，未声明的异常保留裁决。错位 --intent 给出正确调用示例 |
| P1 | openspec-pipeline 报告与归档 | 绑定明确的宿主会话，区分排队、双审、合回、宿主结束，分开统计主代理和子代理。结束后追加机器终态，避免把预计保留工作树写成事实 |
| P2 | test-environment 多服务适配 | 优先 Redis，验证前缀、ACL、脚本和异步消费者。按实际测试与启动依赖决定服务集合。跨项目实测后增加其他 Provider |

下一次实验固定基线、规格、模型和测试范围，分别记录冷启动次数、复用次数、首次准备时间、租约释放、回归结果、模型耗时和工作树清理结果。60～65 分钟仅为探索目标，不能以缩减回归范围换取达标。
