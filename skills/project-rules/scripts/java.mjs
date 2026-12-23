import fs from 'node:fs';
import path from 'node:path';

// 只使用仓库内证据，不执行 Maven、Gradle 或项目脚本。
export function detect(root) {
  const has = file => fs.existsSync(path.join(root,file));
  const read = file => has(file) ? fs.readFileSync(path.join(root,file),'utf8') : '';
  const pom = read('pom.xml').replace(/<!--[\s\S]*?-->/g,'');
  const gradle = read('build.gradle') + read('build.gradle.kts');
  const build = pom + gradle;
  const flags = new Set();
  let count = 0;
  function scan(dir) {
    if (!has(dir) || fs.lstatSync(path.join(root,dir)).isSymbolicLink()) return;
    for (const entry of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
      const file = dir+'/'+entry.name;
      if (entry.isDirectory()) scan(file);
      if (!entry.isFile() || !file.endsWith('.java')) continue;
      count++;
      for (const layer of ['domain','application','infrastructure','interfaces'])
        if (file.includes('/'+layer+'/')) flags.add(layer);
      if (file.startsWith('src/test/')) {
        const source = read(file);
        if (/^\s*import (?:static )?org\.junit\.jupiter\./m.test(source)) flags.add('jupiter');
        if (/^\s*import org\.junit\.(Test|runner|Before|After)\b/m.test(source)) flags.add('junit4');
      }
    }
  }
  if (has('src') && !fs.lstatSync(path.join(root,'src')).isSymbolicLink()) {
    scan('src/main/java');
    scan('src/test/java');
  }
  const modules = [];
  for (const [name,re] of Object.entries({
    mongodb:/data-mongodb/, jpa:/data-jpa|hibernate-core/, redis:/data-redis/,
    feign:/openfeign/, mapstruct:/mapstruct/, lombok:/lombok/
  })) if (re.test(build)) modules.push(name);
  if (['domain','application','infrastructure','interfaces'].every(x=>flags.has(x))) modules.push('ddd');
  for (const key of ['junit4','jupiter']) if(flags.has(key)) modules.push(key);
  const jdk = (pom.match(/<(?:maven\.compiler\.release|java\.version|maven\.compiler\.source)>\s*(?:1\.)?(\d+)\s*</)
    ?? gradle.match(/(?:JavaLanguageVersion\.of\(|sourceCompatibility\s*=\s*['"]?(?:1\.)?)(\d+)/))?.[1];
  const boot = pom.match(/<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([\d.]+)<\/version>/)?.[1]
    ?? pom.match(/<spring-boot.version>([\d.]+)<\/spring-boot.version>/)?.[1];
  const wrapper = (has('mvnw') || has('mvnw.cmd')) &&
    /^\s*distributionUrl\s*=\s*\S+/m.test(read('.mvn/wrapper/maven-wrapper.properties'));
  const tool = pom && gradle ? null : pom ? (wrapper ? 'mvnw' : 'mvn') :
    gradle ? (has('gradlew') && has('gradle/wrapper/gradle-wrapper.properties') ? 'gradlew':'gradle') : null;
  const warnings = [];
  if (build.includes('spring-boot') && !boot) warnings.push('未确定 Spring Boot 版本，请核对父 POM 或依赖管理');
  if (!tool) warnings.push('构建工具不明确');
  if (!jdk) warnings.push('未确定 Java 目标版本，请核对父 POM 或工具链');
  if (pom && !wrapper && (has('mvnw')||has('mvnw.cmd'))) warnings.push('Maven Wrapper 配置不完整');
  if (/<modules>/.test(pom) || has('settings.gradle') || has('settings.gradle.kts'))
    warnings.push('仅检查根模块，请单独核对子模块');
  return {java:!!(count || pom || /\bjava\b/.test(gradle)),tool,jdk,boot,modules,warnings};
}

export function render({tool,jdk,boot,modules}) {
  const has = name => modules.includes(name);
  const files = {};
  const index = [];
  function rule(name,topic,patterns,lines) {
    const file = '.agents/rules/'+name+'.md';
    files[file] = ['# '+topic,'',...lines.filter(Boolean).map(x=>'- '+x),''].join('\n');
    index.push('| '+topic+' | '+patterns.map(p=>'`'+p+'`').join('、')+' | `'+file+'` |');
  }
  rule('coding','Java 编码',['**/*.java'],[
    '导入规范遵循项目格式。无重名冲突时使用 import，增加构造依赖时同步检查调用方、测试与 mock。',
    '遵循所在模块的命名、注入和格式约定。优先复用已有能力，避免为偶然相似的业务提前抽象。',
    '保留异常原因，不吞异常。用有业务含义的常量或枚举表达状态。公共契约说明参数边界、副作用与失败语义。',
    has('mapstruct') && 'DTO 转换优先沿用 MapStruct，显式处理空值和敏感字段。领域状态通过业务方法更新。',
    has('lombok') && 'Lombok 修改须复核生成的构造器、访问器和相等性，检查所有构造调用及测试夹具。'
  ]);
  if (has('ddd')) {
    rule('domain','领域模型与服务',['**/domain/**'],[
      '由领域行为维护不变量。区分实体标识相等与字段值相等。领域逻辑不依赖 HTTP 协议。',
      '事件发布复核事务提交时机、重复投递和失败处理。']);
    rule('application','应用编排',['**/application/**'],[
      '复用领域服务编排用例，沿用项目的映射器和事件组件。明确事务边界，避免将远程副作用误作本地事务。']);
    rule('interfaces','接口契约',['**/interfaces/**'],[
      '校验请求、鉴权、数据归属及响应字段。保持既有错误码和分页口径，验证越权、空结果与边界输入。']);
  }
  if (has('jpa') || has('mongodb') || has('ddd'))
    rule('persistence','仓储与查询',['**/domain/repository/**','**/infrastructure/persistence/**','**/*Repository*.java'],[
      '仓储负责数据访问。核对归属、状态、软删除和分页计数，使用真实持久层验证查询语义。',
      has('jpa') && 'JPA 变更核对聚合边界、字段映射、级联、懒加载及事务内写入，检查 N+1 查询。',
      has('mongodb') && 'MongoDB 核对文档映射与索引。数组展平分页须保证行和总数口径一致。']);
  if (has('ddd') || has('redis') || has('feign'))
    rule('infrastructure','基础设施与外部调用',['**/infrastructure/**','**/*Client.java'],[
      '复用现有适配器，明确超时、失败传播和可观测性。',
      has('feign') && 'Feign 沿用项目执行器，按调用的幂等性选择重试策略，避免重复产生写入副作用。',
      has('redis') && 'Redis 变更复核键空间隔离、序列化兼容、过期与失效时机。']);
  rule('testing','编写或运行测试',['src/test/**'],[
    '纯单测隔离外部服务。集成测试先核实实际生效的 profile、连接地址及配置覆盖来源。隔离无法证明时停止相关测试并报告。',
    '根据项目测试环境说明检查依赖就绪情况。权限、事务、查询和并发风险在对应真实边界验证。',
    has('junit4') && 'JUnit 4 用例沿用 org.junit.Test 和现有 Runner。',
    has('jupiter') && 'JUnit Jupiter 用例沿用 org.junit.jupiter.api 和现有扩展。',
    '当实体仅按标识比较时，对关键字段分别断言，避免漏检内容差异。']);
  files['AGENTS.md'] = ['# Java 服务开发约定','','## 构建与边界','',
    jdk && '- Java 目标版本 '+jdk+'，构建前核对项目要求和实际 JAVA_HOME。不得写死个人路径。',
    boot && '- Spring Boot '+boot+'，保持现有依赖管理与版本兼容。',
    tool && '- 项目构建工具为 `'+tool+'`。流水线内遵守项目的构建入口和测试环境约定。',
    has('ddd') && '- 沿用领域分层。接口通过应用层编排领域能力，禁止接口直接操作仓储。辅助映射与配置组件按项目约定使用。',
    '- 禁止泄露凭证、敏感日志或绕过权限和数据隔离。测试仅使用本地隔离依赖，禁止访问共享环境。存量风格例外不豁免这些要求。',
    '', '## 开发与验证','',
    '- 先理解目标调用链和受影响契约。最小改动，保留无关存量代码。跨领域变更扩大影响分析。',
    '- 行为变更先写失败测试，再最小实现并回归。禁止删除失败测试来通过验证。文档变更检查内容和引用。',
    '- 需要决策时优先使用宿主的结构化选项。汇报改动、可复查的验证证据和未验证项。',
    '', '## 专项规则','',
    '修改、审查或执行相关任务前，按任务或路径读取所有匹配文件。多条同时生效，冲突先询问。路径相对仓库根目录。',
    '', '| 任务 | 路径 | 规则文件 |','|---|---|---|',...index,''
  ].filter(x=>typeof x==='string').join('\n');
  return files;
}
