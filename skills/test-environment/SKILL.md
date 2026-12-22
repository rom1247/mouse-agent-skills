---
name: test-environment
description: 探测项目中间件、初始化 Spring Boot 测试适配，管理 OpenSpec 原生工作树定向 Maven 测试的 MySQL 或 Redis。
metadata:
  version: "1.3.0"
---

# 任务级测试环境

## 项目接入

使用 Node.js 22.20+，T 指向本技能 scripts 目录。探测与应用不启动容器，无需已有 OpenSpec 变更。

```bash
node T/project.mjs detect PROJECT
node T/project.mjs plan PROJECT
node T/project.mjs apply PROJECT
node T/project.mjs verify PROJECT
```

detect 和 plan 只读，返回构建工具、中间件证据文件、计划修改和排除的测试。apply 仅对 AUTO_ADAPTABLE 写入，重复运行不改已适配文件。verify 只验结构与托管摘要，非 READY 退出 1。适配须在业务范围冻结前完成，随项目一起版本管理。缺少适配时可独立运行 apply，无需重装 OpenSpec。

middleware 分开列出 project（构建与应用配置）、development（开发推荐及 Compose 证据）、testing（测试源码和测试配置）。仅测试证据决定适配范围。检查根目录和 docker/ 中的 compose.yml、compose.yaml、docker-compose.yml、docker-compose.yaml。仅静态核对简单 image 字面量，复杂表达式标为未知。版本差异需说明，不能据此修改测试清单。test-services-changed 表示真实测试依赖范围发生变化，核对基类与清单；unmanaged-or-edited 需先核实清单摘要。开发环境由 Bootstrap 2.2 选装。

任务环境与开发生成器共用 scripts/images.json。任务环境仍通过标准输入创建独立 Compose，不读取开发凭据、端口和卷。测试项目无需开发 Compose。

自动写入支持单模块 Maven、Spring Boot、静态 mysql:8 标准三项数据源、redis:7-alpine 或同基类组合。Redis 限 GenericContainer 的 6379 端口，registerRedisProperties 显式注册 spring.data.redis.host、port 与 app.redis.key-prefix（冷路径 test:）。应用必须将前缀用于实际键。已识别的脚本、订阅、定时消费者、集群配置和不明前缀转人工复核，禁止自动改业务键。只处理已识别的锁观察和时间夹具，独立迁移容器保持冷启动。其他中间件仅探测，未支持的服务组合、自定义生命周期、手写清单和托管基类漂移保留原样。核实 REVIEW_REQUIRED 的原因，禁止覆盖手写配置。已有手动 Redis 接入仍按原协议运行。

先跑已登记测试，检查回执 environment.mode=task、不同 buildId、无额外 MySQL 启动。再清理并跑独立全量，核对 cold-check。无法进行实际测试时单列限制。普通 IDE 和 Maven 无租约时继续原测试路径。

## 运行与回收

在 linked worktree 根目录执行 `node S/native.mjs environment NAME detect`。S 为 openspec-pipeline/scripts 绝对路径。仅支持本地 Docker 和 Compose、已缓存的 mysql:8 或 redis:7-alpine、Python 3.9+。不下载镜像。根目录 test-environment.json 只列已适配的测试。

```json
{"version":1,"services":["mysql"],"integrationTests":["IntegrationTestBaseIT"]}
```

前台串行。detect 只检测，status 查资源，首次命中自动 prepare，恢复先确认旧进程退出，再 recover。异常、暂停或结束时执行 cleanup 并查 status。锁冲突、归属不符、连接未释放或健康检查失败时停止，检查本次资源，禁止全局清理。进程中断留下租约时下次准备重建专属环境。手动 prepare 的启动时间另计。

通过 [Maven 协议](../openspec-pipeline/references/maven.md) 构建。项目只连接 127.0.0.1，使用子进程变量 PIPELINE_DB_PORT、PIPELINE_DB_NAME（兼用户名）、PIPELINE_DB_PASSWORD。观察锁使用 PIPELINE_OBSERVER 和 PIPELINE_OBSERVER_PASSWORD。每次独立建库、授权、运行项目迁移、删除用户和库。禁止打印凭据。

仅当项目已适配 Redis 时添加 redis，使用 PIPELINE_REDIS_PORT、PIPELINE_REDIS_USER、PIPELINE_REDIS_PASSWORD 和 PIPELINE_REDIS_PREFIX。当前 ACL 仅支持 get/set/del/ping/expire/ttl。锁脚本、订阅、后台消费者和全局操作须另行隔离，禁止 FLUSHALL。普通 Maven、迁移和最终全量需项目自行提供冷启动路径。
