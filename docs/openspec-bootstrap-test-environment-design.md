# OpenSpec Bootstrap 与 test-environment 联合改造方案

目标版本为 Bootstrap 2.2.0 和 test-environment 1.3.0。保留 Pipeline 4.6 和 test-environment.json v1。升级时把两个技能目录一起更新，已有项目先运行 plan，按需提供决策再 apply、verify。

## 一次初始化应当发生什么

以已有 Spring Boot 项目为例。团队修改过任务规则，应用使用 MySQL 和 Redis，已登记的集成测试只依赖 MySQL。

1. Bootstrap 先只读预览。列出会自动升级的规则、需要选择的差异、计划生成的开发文件和测试适配范围。
2. 在同一轮询问中让用户选择冲突处理方式，以及是否生成包含 MySQL、Redis 的本地开发环境。两项选择互不绑定。用户已经说明的选择直接采用。
3. 只替换用户选中的规则。生成开发配置后，测试仍只准备 MySQL。初始化不启动容器、不拉镜像、不修改应用连接配置。
4. 再次运行时，未变化的决定不重复询问。分别汇报规则是否生效、开发配置是否可用、测试适配是否就绪以及实际执行过的验证。

## 升级前的问题与职责分配

- [bootstrap.mjs](../skills/openspec-bootstrap/scripts/bootstrap.mjs) 已按键、旧键和托管指纹判断差异。当前冲突保留，整体替换会扩大修改范围。verify 接受旧键，无法单靠它证明新规则已下发。当前主流程写入后才调用同级测试脚本。
- [project.mjs](../skills/test-environment/scripts/project.mjs) 将根目录 Compose、构建文件、源码等命中结果合并。新增开发依赖可能改变测试适配器名称，甚至让有效清单被判为不匹配。
- [environment.py](../skills/test-environment/scripts/environment.py) 读取 v1 清单，根据固定镜像表生成临时 Compose。[maven.mjs](../skills/openspec-pipeline/scripts/maven.mjs) 决定定向测试是否进入任务环境。普通 Maven、独立迁移和最终冷全量沿用原路径。

保留两个技能。Bootstrap 管交互、规则和开发文件写入。test-environment 管中间件识别、兼容镜像目录、测试适配与隔离。沿用同级脚本调用，扩展 project.mjs 的只读结果，Bootstrap 不再实现另一套探测。单独运行 test-environment 不生成开发文件。缺少同级技能时，规则流程仍可用，开发功能明确标记不可用。首期不新增第三个技能。

## 规则冲突决策

| 条件 | 计划与默认行为 |
| --- | --- |
| 缺失、内容一致、未被项目改写的托管版本 | 沿用 add、keep、update，不询问 |
| conflict、内容不同的 keep-unmanaged、旧键无法安全迁移 | 列为待决项，展示位置、原文、建议文本及行为影响 |
| 新旧键并存、重复键、布局无法可靠定位 | 标为人工处理，禁止自动删键或整段重写 |
| 键不同但含义可能互斥 | Agent 引用原文说明影响，单独复核，不凭关键词自动覆盖 |
| 项目修改过模板 | 单列文件差异，默认保留，批量规则选择不涉及模板 |

按 context 或 rules + artifact + 键定位。每项可选择保留、采用新版、合并。允许批量处理展示过的普通项。权限、事务、安全等项目明确约束单列，逐项确认改动。合并时先给出最终文本，用户认可后按项目自定义内容保存。整体 --replace 仍需明确要求和完整预览，不能用于实现单项替换。

**决策协议**。plan 返回 conflicts，每项包含 id、previousKey、current、proposed、reason 和双方摘要。新增 --decisions <临时 JSON 文件>，plan 与 apply 共用。示例仅示意字段，实际摘要使用完整值。

~~~json
{
  "rules": [
    {"id":"rules/tasks/example","currentHash":"…","proposedHash":"…","choice":"replace"}
  ],
  "devCompose":{"choice":"generate","services":["mysql","redis"]}
}
~~~

- 交互由 Agent 完成，脚本保持非交互。带决定重新 plan，展示最终差异。apply 在任何写入前重算并校验目标、旧键与摘要，拒绝重复、未知、过期决定。仅允许替换已定位的单条内容。merge 另需单条纯文本，按现有 YAML 布局安全序列化并回读验证。
- 无决定时兼容旧调用，保留冲突、跳过开发文件、报告未决项，继续独立可执行的工作。未回答不记为用户选择。manual 模式仍按现有手工流程处理。
- openspec/bootstrap.json 新增可选 decisions，保留或合并只存定位、最终项目文本摘要和候选摘要。双方均未变化才抑制重复询问。采用新版才更新对应 managed 指纹并清除旧键记录。重建 answers 时保留仍有效的决策。不要将用户合并文本标成可自动升级。
- verify 对选择替换的条目校验新文本、旧键迁移和实际 instructions 输出。保留、合并、未决逐项汇报。无法获取 instructions 时仅报告文件核验结果。

## 开发环境与测试环境如何共享定义

### 发现与选择

project.mjs 新增 middleware 结果，按中间件分别给出开发证据、测试证据、Compose 路径、可识别镜像及兼容结论。只返回相对路径和必要元数据，不返回环境变量、连接串或密码。

1. 在根目录与 docker/ 下检查 compose.yaml、compose.yml、docker-compose.yaml、docker-compose.yml。拒绝越界路径和符号链接。已有配置优先沿用位置。多文件时展示候选，需使用其中定义时让用户指定，不隐式叠加。
2. 应用配置和构建依赖用于推荐开发服务。测试服务以可识别测试基类、夹具与有效清单为准。Compose 单独命中不触发测试改写，构建或应用证据有歧义时保留复核提示。已有清单仍须校验摘要、基类和适配器，禁止为了匹配开发环境重写清单。
3. 缺少 Compose 且有支持的开发依赖时询问一次，可按推荐生成、调整服务列表或跳过。无证据时仅用户显式要求才询问服务。明确跳过按依赖集合记忆，依赖变化可再提示。已有配置缺少服务时列出差异，首期不修改手写 Compose，也不并排生成第二份。

### 开发文件

默认生成 docker/docker-compose.yml、docker/.env.example、docker/README.md。按需追加 docker/.gitignore 中的 .env 规则，已有文件只做去重追加并列入预览。无需额外配置时不创建空目录。示例文件只含变量名及非敏感默认值，密码使用必填变量。仅绑定 127.0.0.1，端口可调，使用项目独立命名卷，避免固定容器名。README 写清从项目根目录启动、停止、数据保留和应用连接方式。

生成前检查整组文件冲突，任一目标被手写占用则跳过整组并列明原因。记录生成文件摘要，重跑无变更不写入。用户改动后保留；服务变化只预览差异，经确认才更新未改写的托管文件。删除已生成文件不自动补回。可用时用临时占位变量执行 docker compose -f docker/docker-compose.yml config --quiet 校验生成内容，不输出展开配置。缺少工具时标记未验证，不阻塞规则安装。

### 镜像兼容与隔离

首期只支持现有测试路径已验证的 mysql:8 与 redis:7-alpine。把镜像、容器端口集中到 test-environment 内的静态 JSON 目录，由 Node 生成器与 Python 运行时共同读取。测试基类匹配与目录做一致性测试。保留 test-environment.json v1 结构、摘要算法和 Pipeline 调用方式。

| 来源 | 处理 |
| --- | --- |
| 新生成的开发配置 | 从同一目录选择镜像，开发与任务测试使用相同标签 |
| 已有 Compose 明确声明兼容镜像 | 按服务核对并映射到目录项，报告匹配来源 |
| 版本不同，例如 mysql:8.4 | 报告开发、任务和冷测试的差异，保留现有测试路径，不自动切换 |
| 变量、锚点、构建镜像或多文件合并无法静态确定 | 标记未知，不执行项目配置，不推测实际版本 |

首期对手写文件只识别能够可靠定位的 services 下简单字面量 image，遇到复杂 YAML 保守返回未知。无需 Docker 即可运行 detect 和 plan。运行时只消费测试清单和受支持目录，不读取开发文件。相同标签无法保证镜像内容完全一致。将来允许透传更多版本前，需要同时验证 Java 冷启动、Python 启动脚本、迁移兼容性和本地缓存，并按镜像身份决定是否重建任务容器。

开发端口、卷、密码、网络、启动命令、初始化脚本均不传给测试。继续使用任务独立资源、动态端口、每次构建独立数据库或 Redis 身份及前缀。cleanup 仅按原归属校验回收任务资源。开发容器运行与否不影响测试。

## 探测与回归标准

旧版把 Compose 中的 Redis 计入测试服务。在 MySQL 夹具中，首次适配从 AUTO_ADAPTABLE 变为 REVIEW_REQUIRED（redis-prefix-or-container），已有适配从 READY 变为 REVIEW_REQUIRED（unmanaged-or-edited），导致 Maven 跳过任务复用。新版按下表处理。

| 变化 | 适配结果 |
| --- | --- |
| 根目录或 docker/ 新增开发 Redis、RabbitMQ | MySQL 的 READY 或 AUTO_ADAPTABLE 不变，清单不变 |
| 仅应用配置或构建文件声明中间件 | 进入 project 和 development，不自动扩大 testing |
| 已适配后测试配置新增 Redis | REVIEW_REQUIRED，test-services-changed |
| 清单摘要改变、基类改写 | REVIEW_REQUIRED，保留现有文件 |
| Compose 镜像版本不同 | middleware.compose 中标记 mismatch，不切换任务镜像 |

## 交付顺序与验收

1. **规则决策**。扩展 [Bootstrap 测试](../tests/openspec-bootstrap/bootstrap.test.mjs)。覆盖混合选择、旧键改名、合并保留项目红线、重复运行、修改后重新询问、过期决定零写入、模板和无关配置不变。
2. **拆分探测与统一镜像目录**。扩展 [项目适配测试](../tests/test-environment/project.test.mjs) 与 [运行时测试](../tests/test-environment/test_environment.py)。覆盖两级目录、文件歧义、复杂配置、版本不符、仅开发用 Redis、既有 v1 清单以及无 Compose 项目。对比改造前后已适配项目的清单和冷启动行为。
3. **接入开发文件生成**。先在内存中预览生成结果，测试计划只依据测试文件和清单计算，开发文件不参与适配。Bootstrap 写入前统一复核计划，分阶段记录实际写入。子步骤失败时列出已完成文件和重试范围，不宣称跨脚本事务。覆盖跳过、已有文件、缺同级技能、无 Docker、重复执行和写入中断。同步更新两个 SKILL.md、CLI 帮助与仓库 README。
4. **联合验证**。用临时 Spring Boot 项目启动开发库并写入哨兵数据。连续两次定向测试核对任务容器 ID 相同、buildId 不同、数据隔离。回收后确认开发容器和哨兵数据完整，再运行独立冷全量。复跑 Bootstrap 确认无新增文件差异、无重复提问。缺少 Docker 或缓存镜像时单列未执行项，不能用结构验证代替运行验证。

## 本次验证记录

Windows，Node.js 24.10.0，OpenSpec CLI 2.2.0，Docker Compose 5.3.0，JDK 21。脚本回归通过 64 项 Bootstrap 与项目适配测试、127 项 Pipeline 测试，以及 7 项 Python 环境测试。真实 Docker 和 Spring 测试均已启用。

- 临时 Spring Boot 项目生成开发配置，Compose 校验通过。以独立项目名启动开发 MySQL 和 Redis，写入 Redis 验证值。测试容器回收后验证值仍在，开发 MySQL 查询成功。最后移除本次临时开发容器、网络和卷。
- 任务环境连续两次 Maven 测试和回收后的冷启动测试均成功。另验复用时端口保持、数据库名变化、上一轮数据库和 Redis 键已清理。
- 临时修改 tasks 的风险复验规则，按预览摘要仅替换该项。真实 openspec instructions 校验通过。安装目录中的脚本再次执行 apply，written 为空。

本次未在 Linux 或 macOS 上实测。Compose 识别只覆盖简单字面量，变量或复杂组合不能据此确认实际镜像。Agent 的自然语言问答由技能说明约束，自动化测试覆盖脚本决策协议。
