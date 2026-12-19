---
name: maven-mirror-switch
description: 在公司 Nexus 与家庭阿里云环境中检查 Maven 实际镜像、诊断超时、验证离线编译、按需切换或恢复当前项目。用于 Maven 回家、回公司、私服不可达、下载慢和 openspec-pipeline 的构建预检。只询问时不切换。
metadata:
  version: "2.0.0"
---

# Maven 环境管理

在项目根使用 Python 3.9+ 和系统 Maven 3.9.x。M 代指本技能的绝对路径 `scripts/maven.py`。先读项目规则和工具链要求，在当前进程设置对应 JAVA_HOME、PATH，核对 `mvn -v`。例如 zt-platform-server-git 使用 JDK 8 与系统 Maven。项目强制 Wrapper 时保留其入口并单独核对，不改 Wrapper 或猜测下载源。

| 用户意图 | 命令 | 行为 |
|---|---|---|
| status，查看配置 | `python -I M status` | 只读静态识别，输出 JSON，不访问网络 |
| doctor，诊断 | `python -I M doctor` | 临时空项目离线验证两条示例路由，只向本机已配置的 Nexus 发无凭据 HEAD |
| auto，自动选策略 | `python -I M auto` | 在受信项目实际执行离线 test -DskipTests，允许写 target，不修改设置 |
| home，回家 | `python -I M home` | 项目级隔离全局与用户 settings，默认离线 |
| company，回公司 | `python -I M company` | 先核对原 Nexus 路由，通过后撤销技能托管的家庭配置 |
| restore，还原 | `python -I M restore` | 校验指纹后撤销本技能创建的文件，不要求 Nexus 可达 |
| 离线构建 | `python -I M run -- test -Dtest=SampleTest` | Maven 输出到 stderr，stdout 为 JSON，退出码跟随构建 |

## 决策和边界

- 查询止于 status，排障按需 doctor。配置模式 company、home、mixed、custom 与网络可达性分开报告。nexusReachable 为 null 表示没有可信探测对象，false 包括超时与 HTTP 拒绝。路由只验证 central 和 spring-milestone。自定义参数、MAVEN_ARGS、代理、profile 和 IDE 覆盖需要另核实，不能据此声称所有仓库可用。
- auto 优先离线。确需补齐且项目允许使用已批准的公司私服时加 `--recover`。仅默认公司配置、Nexus 探测通过、两条路由一致、离线依赖缺失才允许一次限时联网，随后再离线验证。编译错误不触发联网。可用 `--skip-git` 处理已确认的 git-commit-id 插件兼容问题。离线预检不等于测试通过。不要自动执行 deploy、-U 或清理共享缓存。
- home 仅在明确要求切换时执行。既有 .mvn/maven.config、.mvn/settings.xml 或未知配置保留。只有已确认全部坐标、父 POM、插件及传递依赖均可公开，且用户需要在线下载时才用 `home --public-only`。仅 central 走阿里云，其他远程仓库阻止。私有缓存可能因 Maven 的仓库来源限制不可用，此时优先 restore 后沿用公司配置加 -o。不要复制凭据。不要提交 .mvn/mirror-switch/ 或本次生成的 maven.config。
- 手动切换后若 IDEA 自行覆盖 Maven 设置，检查 Maven Home、User settings、离线开关和 Reload 结果。IDE 与 CLI 分别验证。不要编辑 workspace.xml。无人值守任务不触碰 IDE。
- 原生流水线按 openspec-pipeline 的 Maven 协议执行。禁止在自动任务中执行 home、company 或 restore。
