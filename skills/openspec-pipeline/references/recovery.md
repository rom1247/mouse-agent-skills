# 额度中断与恢复

不改变模型、账户、计费通道和已有交付限制。只相信结构化 429、rate_limit 和已识别错误回执中的重置字段。限额将在 YYYY-MM-DD HH:mm:ss 重置按已确认与本机一致的本地时区解析，加 30 秒缓冲。重置超过 8 天、没有可靠时间或来源不明时暂停。取消、权限、账单、认证错误均不重试。等待期间不调用模型。闲时不安装或启动监控器。

## 独立 Runner

完整计划在 SQLite 保存 retryAt。若工作区未变化且没有控制请求，调度器存活时等待到期、复核工作区、自动重试一次。重试仍失败就停止。可通过 status 和进度卡查看。父进程意外退出时检查残留写入者、状态和计划后再恢复，不能绕开 --checked。旧任务计划保留 60 秒及单次尝试限制。

## 普通 Claude Code + Orca

仅在已有可信 Orca 原生 chat 会话、宿主支持 StopFailure 且已启用相应 hook 时可用。接力后在**目标树根**执行 `node S/watchdog.mjs arm NAME`，绑定当前环境中的 ORCA_AGENT_SESSION_ID 和 ORCA_CLI_COMMAND。S 换为技能 scripts 绝对路径，NAME 换为变更名。不得从模型输出、项目数据或最近标签页猜接收者。

在可信 Claude Code 设置的 hooks 中为 StopFailure 注册以下单项（替换路径和 NAME）。不改全局设置，不覆盖其他 hook。必须确认当前会话实际加载后才报告监控可用。

```json
{"matcher":"rate_limit","hooks":[{"type":"command","command":"node \"C:/path/to/openspec-pipeline/scripts/watchdog.mjs\" hook NAME"}]}
```

仅该会话、该树、该变更发生明确限流且存在可信恢复时刻时，hook 才会写入专属 Git 目录 quota-watch.json 并启动本地等待进程。到期比对状态和工作区摘要、核实原 chat，排队一条固定续跑指令。消息排队不等于已恢复。接收端必须重新检查写入者与断点，不执行外部错误文本。每次 arm 只允许一次恢复，同一故障不得循环重装。

- `node S/watchdog.mjs status NAME` 查询。waiting 表示已登记时间，queued 仅表示已排队。没有确认安排时显示手动恢复。
- `node S/watchdog.mjs cancel NAME` 取消尚未投递的恢复。用户停止、手工接管、换会话或交付前取消。已投递的消息不能撤回。
- 监控进程丢失时，同一绑定会话运行 `node S/watchdog.mjs restart NAME`，前台读取等待计划。claim 冲突或发送状态不确定时核查现场，不重复发送。

## ZCode 普通桌面与其他宿主

未验证可靠唤醒接口时只保留 JSON 断点。能观察到明确重置时间就展示时间和续跑指令。硬中断可能只能在下一次进入时记录 INTERRUPTED。禁止写客户端数据库、自动改用独立 CLI 或承诺已安排唤醒。
