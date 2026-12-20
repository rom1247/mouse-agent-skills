---
name: test-environment
description: 在显式启用的 OpenSpec 原生工作树中为定向 Maven 测试准备、复用、检查和回收 MySQL 或 Redis。
metadata:
  version: "1.0.0"
---

# 任务级测试环境

在 linked worktree 根目录执行 `node S/native.mjs environment NAME detect`。S 为 openspec-pipeline/scripts 绝对路径。仅支持本地 Docker 和 Compose、已缓存的 mysql:8 或 redis:7-alpine、Python 3.9+。不下载镜像。根目录 test-environment.json 只列已适配的测试。

```json
{"version":1,"services":["mysql"],"integrationTests":["IntegrationTestBaseIT"]}
```

前台串行。detect 只检测，status 查资源，首次命中自动 prepare，恢复先确认旧进程退出，再 recover。异常、暂停或结束时执行 cleanup 并查 status。锁冲突、归属不符、连接未释放或健康检查失败时停止，检查本次资源，禁止全局清理。进程中断留下租约时下次准备重建专属环境。手动 prepare 的启动时间另计。

通过 [Maven 协议](../openspec-pipeline/references/maven.md) 构建。项目只连接 127.0.0.1，使用子进程变量 PIPELINE_DB_PORT、PIPELINE_DB_NAME（兼用户名）、PIPELINE_DB_PASSWORD。观察锁使用 PIPELINE_OBSERVER 和 PIPELINE_OBSERVER_PASSWORD。每次独立建库、授权、运行项目迁移、删除用户和库。禁止打印凭据。

仅当项目已适配 Redis 时添加 redis，使用 PIPELINE_REDIS_PORT、PIPELINE_REDIS_USER、PIPELINE_REDIS_PASSWORD 和 PIPELINE_REDIS_PREFIX。当前 ACL 仅支持 get/set/del/ping/expire/ttl。锁脚本、订阅、后台消费者和全局操作须另行隔离，禁止 FLUSHALL。普通 Maven、迁移和最终全量需项目自行提供冷启动路径。
