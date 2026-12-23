# 原生 Maven 行为计划

在新变更的 tasks.md 末尾添加一个如下标记的 JSON 围栏。已有变更不追补，继续原登记流程。仅在方法、夹具和参数矩阵已明确时写入，保留可读的任务和验收说明。所有数字任务恰好属于一个批号，所有批号都要有调度信息。下例包含一个两行测试，只有第二行预期失败。

~~~pipeline-json
{
  "batches": {"B1":["1.1"]},
  "criteria": {
    "review":"已核对 S1 及项目测试纪律",
    "items":[{"id":"AC-DB-01","source":"S1","expected":"成功恰写一行，失败无写入","group":"B1","kind":"test","tasks":["1.1"],"files":["src/test/java/app/OrderIT.java"]}]
  },
  "schedule":{"B1":{"shared":["OrderService","OrderIT"],"query":["OrderService","OrderIT#create"]}},
  "behaviors":{
    "create":{"tasks":["1.1"],"files":["src/main/java/app/OrderService.java","src/test/java/app/OrderIT.java"],"risk":"ordinary","fixture":"mysql",
      "tests":[{"method":"app.OrderIT#create","rows":2,"scenarios":["S1"],"red":{"failures":1,"failedRows":[2],"exceptions":["java.lang.AssertionError","org.opentest4j.AssertionFailedError"]}}]}
  }
}
~~~

- 旧 red.exception 单值精确匹配。仅当两种断言均可表示预期失败时显式使用 exceptions，二者互斥。首选全限定类名，短名必须能在所有模块的测试源码中唯一解析。
- 不要套用示例的业务判断或行号。failedRows 从 1 开始，按同一方法在 Surefire XML 中的顺序递增。部分失败必须填写。并行或顺序不稳定时拆成可定位的方法。无法预判失败时省略 red，仍按项目 TDD 纪律核对真实失败，禁止事后补造红相。
- 保留所有验收来源。无公共条件时用空 items 并写 review。migration 必须有 from 和 to。风险为 high 或 migration 时独立运行。shared 只列实际共享文件、夹具或调用链。详见 [调度](context.md)。
- Pre-apply snapshot 预检围栏，seal 或复用时的 bind 写入断点。已登记时跳过重复录入。其他入口在 batches 就绪后可用 `node S/native.mjs check-setup NAME tasks` 只读检查，再用 `node S/native.mjs setup NAME tasks` 一次写入。以 - 代替 tasks 从标准输入接收同一对象。校验失败查看 error、field 和 example。已开始派发时沿用断点。
- begin.verification[].commands 是传给 native.mjs 的参数数组。按红、绿阶段分别执行，禁止一次连续跑完再改实现。失败核对 XML、现场和后续复测。ruling 引用较晚通过且覆盖原失败方法和行数的回执，旧回执缺明细时单独人工核对。完整冷回归和两位审查员均保留。
