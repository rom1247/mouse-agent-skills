# Pipeline 4.6 验证与使用

2026-12-21。延续 [4.5 计划](openspec-pipeline-4.5-design.md)，使用 openspec-pre-apply 2.2、openspec-pipeline 4.6、test-environment 1.2。Bootstrap 2.1 通过同目录的项目探测脚本获取新能力。

## P1 调度与验证

- 新 Maven 变更可在 tasks.md 内预填[行为计划](../skills/openspec-pipeline/references/setup.md)。snapshot 校验批次、数字任务、公共条件和行为映射，seal 或可复用的 bind 写入工作状态。已有变更沿用原入口。未封存时可以通过 check-setup 预检，再用 setup 单次登记，失败不写部分映射。
- begin 按实际派发的任务返回 verify-behavior 命令参数、方法、行数和预期红相。一个行为横跨多个批次时需把这些批次放进同一派发。未登记 red 的行为不能假称已验证红相。手工构建选项错位时展示可用的命令例子。
- 部分参数预期失败时，新计划用 failedRows 表示 XML 中同一方法的失败序号。自动化测试验证了失败数量相同但行号错误时拒绝认定。仍需人工核对业务断言。原回执含失败方法时，ruling 要求复测覆盖相同方法、相同行数且没有失败、错误和跳过。旧回执缺明细时保留人工复查。
- 原始异常分类与裁决分开保存。summary.failed 为 Maven 非零退出次数，包括预期红相，不能解释为最终失败用例数。

## P1 ZCode 统计与归档

Maven 预检可从显式传入的 PIPELINE_ZCODE_SESSION_ID 或宿主 ZCODE_SESSION_ID 读取 ID，也可使用 native.mjs session 手工登记。验证任务、项目路径和主会话关系，按 runId 过滤事件，不从相似提示词或时间猜测归属。只将已确认主会话的摘要及数值汇总写入归档。归档后在项目主工作区执行以下命令。

```text
node S/finalize.mjs summary RUN_ID
node S/finalize.mjs summary RUN_ID SESSION_ID
```

第一种按登记摘要刷新，第二种用于已确认 ID 的旧档。摘要刷新只读，不修改 Git 提交或归档。宿主结束前 wallMs 缺失，刷新失败时 snapshot 表示截止归档时的结果。缺少 ID 时不能恢复模型开销。无回收归档时仍使用目标树的 metrics。

针对历史 Book 任务补查，返回 MERGED 与 CLEANED，排队 91,001 毫秒，宿主运行 4,342,088 毫秒，双审通过 4,230,476 毫秒，合回 4,296,460 毫秒。主代理 115 次请求、子代理 228 次，非缓存输入分别 350,627 和 498,813。此处仅回放历史数据，不能证明 4.6 的提速幅度。

## P2 Redis 与 MySQL 组合

[独立示例工程](../tests/fixtures/spring-lease) 使用 Spring Boot 4.0.8、JDK 21 和 Maven 离线依赖。自动识别同一测试基类的 MySQL 8 和 Redis 7 Alpine，租约按测试上下文同时分配两个服务。无租约使用 Testcontainers。定向执行仍需全部命中已登记类，迁移和最终全量走冷路径。

实测同一实例的两次独立租约及独立冷启动均通过。每次重新建同名表、验证 Redis 初始键为空、读写当前前缀，并在租约内验证越界写入抛出数据访问异常。Python 另验 ACL 权限、用户释放、键回收与容器归属。三次 Maven 分别为 8.451、5.297、14.178 秒，样本量不能用于外推整轮性能。

Redis 单服务另验识别与重复应用。仅自动接入明确注册 app.redis.key-prefix 的标准 GenericContainer 测试基类。未知前缀、脚本、异步消费、复杂拓扑和外部 URL 等已识别的不兼容情况交人工复核。静态扫描无法证明所有业务键都使用前缀，运行时 ACL 仍限制命令和键空间。当前按共享 Spring 上下文选择服务，不做方法级动态裁剪。未增加 PostgreSQL 等其他中间件的运行支持。

### 复验

在技能仓库执行。Docker 测试要求本地缓存镜像及离线 Maven 依赖，设置 JAVA_HOME 指向 JDK 21。

```powershell
node --test tests/openspec-bootstrap/*.test.mjs tests/openspec-pipeline/*.test.mjs tests/test-environment/*.test.mjs
$env:PIPELINE_DOCKER_TEST='1'
$env:PIPELINE_SPRING_TEST='1'
python -B -m unittest discover -s tests/test-environment
python -B -m unittest discover -s tests/maven-mirror-switch
```
