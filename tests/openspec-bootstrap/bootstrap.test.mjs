// openspec-bootstrap 的脚本测试。运行：node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as bs from '../../skills/openspec-bootstrap/scripts/bootstrap.mjs';

const SCRIPT = fileURLToPath(new URL('../../skills/openspec-bootstrap/scripts/bootstrap.mjs', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../fixtures', import.meta.url));
const ASSETS = bs.DEFAULT_ASSETS_DIR;
const CONFIG = 'openspec/config.yaml';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openspec-bootstrap-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(root, rel, text = 'x\n') {
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const exists = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));
function run(args, cwd = process.cwd(), env = process.env) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { status: r.status, json, stderr: r.stderr.trim() };
}
const POM_JPA_LOMBOK = [
  '<project>',
  '  <artifactId>demo-service</artifactId>',
  '  <dependencies>',
  '    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-data-jpa</artifactId></dependency>',
  '    <dependency><groupId>org.projectlombok</groupId><artifactId>lombok</artifactId><scope>provided</scope></dependency>',
  '  </dependencies>',
  '</project>',
  '',
].join('\n');
const POM_MYBATIS = '<project><dependencies><dependency><artifactId>mybatis-spring-boot-starter</artifactId></dependency></dependencies></project>\n';
const initDefault = () => fs.readFileSync(path.join(FIXTURES, 'openspec-init-default.yaml'), 'utf8');
function javaProject(t, extra = {}) {
  const dir = tmp(t);
  write(dir, 'pom.xml', extra.plain ? POM_MYBATIS : POM_JPA_LOMBOK);
  write(dir, 'src/main/java/com/x/A.java');
  write(dir, CONFIG, fs.readFileSync(path.join(FIXTURES, extra.config ?? 'openspec-init-default.yaml'), 'utf8'));
  if (extra.gradle) write(dir, 'build.gradle.kts', 'plugins {}\n');
  return dir;
}

test('从技能目录联接启动时实际执行 plan 并返回 JSON', (t) => {
  const project = javaProject(t);
  const link = path.join(tmp(t), 'openspec-bootstrap');
  fs.symlinkSync(path.dirname(path.dirname(SCRIPT)), link, 'junction');
  const result = spawnSync(process.execPath, [
    path.join(link, 'scripts', 'bootstrap.mjs'), 'plan', project,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).counts.tasks, 5);
});
/**
 * 测试用的第二个技术栈，不属于发行资产：仓库里目前只有 java 一个栈包，
 * 「弱信号不给 high」「两个栈都有证据时判歧义」「切换栈」这些多栈行为靠它来验证。
 */
const DEMO_STACK = {
  id: 'demo',
  label: '演示用前端栈',
  maturity: 'experimental',
  summary: '测试夹具',
  verify_mode: 'walkthrough',
  detect: [
    { files: ['package.json'], weight: 2 },
    { exts: ['.vue', '.ts', '.js'], weight: 2 },
    { files: ['project.config.json', '*/project.config.json'], weight: 3, strong: true },
  ],
  options: [],
  template_vars: { file_example: '路径/文件名.demo' },
  context: [{ key: '演示条款：', text: '演示条款：只在前端演示栈出现.' }],
  rules: { tasks: [{ key: '演示任务规则', text: '演示任务规则：走查通过.' }] },
  commands: {},
  notes: [],
};
function demoAssets(t) {
  return patchedAssets(t, (a) => writeJson(path.join(a, 'stacks/demo.json'), DEMO_STACK));
}
const initDefaultEn = fs.readFileSync(path.join(FIXTURES, 'openspec-init-default-en.yaml'), 'utf8');
const ctxLines = (text) => bs.parseConfig(text).context.items.map((i) => i.text);
const ruleLines = (text, art) => bs.parseConfig(text).rules.artifacts[art].items.map((i) => i.text);
const actions = (list) => Object.fromEntries(list.map((c) => [c.key, c.action]));

const CUSTOM = [
  'schema: spec-driven',
  'context: |',
  '  项目红线：订单金额必须用 BigDecimal.',
  '  语言：所有产出物必须使用简体中文.',
  'rules:',
  '  proposal:',
  '    - 提案必须写明回滚方案.',
  '  tasks:',
  '    - 每个任务不超过半天.',
  'operations:',
  '  apply:',
  '    guidance:',
  '      - Keep test summaries concise',
  '',
].join('\n');

// ---------------------------------------------------------------- detect

test('detect：Maven 项目识别为 java；构建工具、JPA、Lombok 都从 pom.xml 探测，不问用户', (t) => {
  const dir = javaProject(t);
  const r = run(['detect', dir]);
  assert.equal(r.status, 0);
  assert.equal(r.json.stack, 'java');
  assert.equal(r.json.confidence, 'high');
  assert.equal(r.json.candidates.find((c) => c.id === 'java').strong, true);
  assert.deepEqual(r.json.options, {
    build: { value: 'maven', source: 'detect' },
    persistence: { value: 'jpa', source: 'detect' },
    lombok: { value: 'yes', source: 'detect' },
  });
  assert.deepEqual(r.json.unresolved, []);
  assert.deepEqual(r.json.state, { openspecDir: true, config: 'default', answers: null });
  assert.ok(r.json.availableStacks.some((s) => s.id === 'generic'));
});

test('detect：只有 gradle 构建文件时构建工具是 gradle', (t) => {
  const dir = javaProject(t, { config: 'openspec-init-default.yaml', gradle: true });
  fs.rmSync(path.join(dir, 'pom.xml'));
  const r = run(['detect', dir]);
  assert.equal(r.json.options.build.value, 'gradle');
});

test('detect：Maven 和 Gradle 并存时构建工具不猜，留给用户确认', (t) => {
  const dir = javaProject(t, { gradle: true });
  const r = run(['detect', dir]);
  assert.equal(r.json.stack, 'java');
  assert.equal(r.json.options.build, null);
  assert.deepEqual(r.json.unresolved.map((o) => o.id), ['build']);
  const p = run(['plan', dir, '--set', 'build=gradle'], dir);
  assert.equal(p.status, 0);
  assert.equal(p.json.hints.commands.test_one, 'gradle test --tests "包名.类名.方法名"');
});

test('detect：小程序、Vue 网页应用都没有对应栈包，探测不到，不猜', (t) => {
  const miniapp = tmp(t);
  write(miniapp, 'package.json', '{}');
  write(miniapp, 'project.config.json', '{}');
  write(miniapp, 'pages/index/index.wxml');
  write(miniapp, 'app.ts');
  const vue = tmp(t);
  write(vue, 'package.json', '{}');
  write(vue, 'vite.config.ts');
  write(vue, 'src/main.ts');
  write(vue, 'src/App.vue');
  for (const dir of [miniapp, vue]) {
    const r = run(['detect', dir]);
    assert.equal(r.json.stack, null);
    assert.equal(r.json.confidence, 'none');
    assert.deepEqual(r.json.availableStacks.map((s) => s.id), ['java', 'generic']);
    assert.match(run(['plan', dir], dir).stderr, /无法确定技术栈/);
  }
});

test('detect：只有弱信号的栈分数再高也不给 high，命中 strong 的专有信号才算数', (t) => {
  const assets = demoAssets(t);
  const dir = tmp(t);
  write(dir, 'package.json', '{}');
  write(dir, 'vite.config.ts');
  write(dir, 'src/App.vue');
  const weak = run(['detect', dir, '--assets', assets]);
  assert.equal(weak.json.confidence, 'low');
  assert.equal(weak.json.candidates.find((c) => c.id === 'demo').score, 4);
  assert.equal(weak.json.candidates.find((c) => c.id === 'demo').strong, false);
  write(dir, 'project.config.json', '{}');
  const strong = run(['detect', dir, '--assets', assets]);
  assert.equal(strong.json.confidence, 'high');
  assert.equal(strong.json.stack, 'demo');
});

test('detect：前后端同仓时两个栈都拿到足够证据，判歧义而不是替用户选', (t) => {
  const dir = tmp(t);
  write(dir, 'backend/pom.xml', POM_JPA_LOMBOK);
  write(dir, 'backend/src/main/java/com/x/A.java');
  write(dir, 'frontend/project.config.json');
  write(dir, 'frontend/pages/index/index.wxml');
  const r = run(['detect', dir, '--assets', demoAssets(t)]);
  assert.equal(r.json.confidence, 'ambiguous');
  const by = Object.fromEntries(r.json.candidates.map((c) => [c.id, c]));
  assert.equal(by.java.score, 5, '子目录里的后端也算数');
  assert.equal(by.demo.score, 3, '分差够大，判歧义靠的是「另一个栈也拿到足够证据」，不是分数接近');
  assert.equal(by.java.strong, true);
  assert.equal(by.demo.strong, true);
  assert.equal(by.java.detectedOptions.persistence, 'jpa', '子目录里的 pom 也做内容匹配');
  assert.equal(run(['detect', dir]).json.confidence, 'high', '只有 java 一个栈包时，同仓的前端目录不影响后端项目的判断');
});

test('detect：Java 后端里带一点前端脚本，仍然是 java', (t) => {
  const dir = javaProject(t);
  write(dir, 'package.json', '{}');
  write(dir, 'scripts/build.js');
  const r = run(['detect', dir]);
  assert.equal(r.json.stack, 'java');
  assert.equal(r.json.confidence, 'high');
});

test('detect：空目录和没有栈包的技术栈都探测不到，并列出可选项', (t) => {
  const empty = tmp(t);
  const r = run(['detect', empty]);
  assert.equal(r.json.stack, null);
  assert.equal(r.json.confidence, 'none');
  const py = tmp(t);
  write(py, 'pyproject.toml', '[project]\n');
  const p = run(['detect', py]);
  assert.equal(p.json.confidence, 'none');
  assert.ok(p.json.availableStacks.map((s) => s.id).includes('java'));
});

test('plan：技术栈确定不了就报错并给可选值，不猜', (t) => {
  const dir = tmp(t);
  const r = run(['plan', dir], dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /无法确定技术栈/);
  assert.match(r.stderr, /--stack/);
});

// ---------------------------------------------------------------- 写入模式

test('新项目：write 模式、默认 full，写出 12 行 context、15 条规则、3 个模板和答案文件', (t) => {
  const dir = javaProject(t);
  const plan = run(['plan', dir], dir);
  assert.equal(plan.status, 0);
  assert.equal(plan.json.config.mode, 'write');
  assert.equal(plan.json.profile, 'full');
  assert.equal(plan.json.language, '简体中文');
  assert.equal(plan.json.init.needed, false);
  assert.equal(plan.json.counts.context, 12);
  assert.deepEqual(Object.fromEntries(Object.entries(plan.json.counts).filter(([k]) => bs.RULE_ARTIFACTS.includes(k))), { proposal: 2, specs: 2, design: 6, tasks: 5 });
  assert.equal('content' in plan.json.config, false, 'write/merge 模式不重复输出整份文件，diff 已足够');
  assert.ok(plan.json.config.diff.length > 0);
  assert.equal(exists(dir, CONFIG), true, 'plan 不写文件');
  assert.equal(exists(dir, 'openspec/bootstrap.json'), false, 'plan 不写文件');

  const applied = run(['apply', dir], dir);
  assert.equal(applied.status, 0);
  assert.equal(applied.json.configMode, 'write');
  assert.deepEqual(applied.json.written, [CONFIG, 'openspec/templates/design-large.md', 'openspec/templates/design-medium.md', 'openspec/templates/design-small.md', 'openspec/bootstrap.json']);
  const text = read(dir, CONFIG);
  const lines = ctxLines(text);
  assert.equal(lines.length, 12);
  assert.match(text, /流水线构建：.*maven-check/);
  assert.doesNotMatch(text, /每个'红'仅包含|复述rules|启用 subagent 探索/);
  assert.match(text, /风险复验：.*事务/);
  assert.deepEqual(bs.RULE_ARTIFACTS.map((a) => ruleLines(text, a).length), [2, 2, 6, 5]);
  assert.match(text, /^schema: spec-driven$/m);
  assert.ok(lines[0].startsWith('语言：所有产出物必须使用简体中文'));
  assert.ok(lines.some((l) => l.startsWith('编辑预检：') && l.includes('import 撞名核对') && !l.includes('Lombok')), '栈包覆盖了基础集的通用编辑预检');
  assert.ok(lines.some((l) => l.startsWith('Lombok预检：')), '构建文件里声明了 Lombok 才写');
  assert.ok(lines.some((l) => l.startsWith('verify场景穿透：') && l.includes('JpaRepository')), '构建文件里声明了 JPA 才写');
  assert.match(read(dir, 'openspec/templates/design-large.md'), /`路径\/文件名\.java`/);
  const answers = JSON.parse(read(dir, 'openspec/bootstrap.json'));
  assert.equal(plan.json.version, bs.VERSION);
  assert.equal(answers.version, bs.VERSION);
  assert.equal(answers.selection.stack, 'java');
  assert.deepEqual(answers.selection.options, { build: 'maven', persistence: 'jpa', lombok: 'yes' });
  assert.equal(Object.keys(answers.managed.context).length, 12);
  assert.equal(Object.keys(answers.templates).length, 3);
  assert.equal(run(['verify', dir], dir).json.ok, true);
});

test('apply：项目里还没有 openspec/ 时拒绝，并给出 init 命令', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  const r = run(['apply', dir], dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /还没有 openspec\/ 目录/);
  assert.match(r.stderr, /openspec init .*--tools agents --no-copilot-cloud --no-animation/);
  const plan = run(['plan', dir, '--tools', 'zcode'], dir);
  assert.equal(plan.json.init.needed, true);
  assert.match(plan.json.init.command, /--tools zcode /);
});

test('重复执行是幂等的：第二次没有新增也没有更新', (t) => {
  const dir = javaProject(t);
  assert.equal(run(['apply', dir], dir).status, 0);
  const first = read(dir, CONFIG);
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.config.mode, 'merge');
  assert.deepEqual(plan.json.config.diff, []);
  assert.ok(Object.values(plan.json.config.changes.rules).every((list) => list.every((c) => c.action === 'keep')));
  assert.deepEqual(plan.json.templates.map((x) => x.action), ['skip', 'skip', 'skip']);
  const again = run(['apply', dir], dir);
  assert.equal(read(dir, CONFIG), first);
  assert.deepEqual(again.json.written, []);
});

test('--profile standard 只写基础 4 行 context，加上按构建文件探测到的 Lombok 预检', (t) => {
  const dir = javaProject(t);
  run(['apply', dir, '--profile', 'standard'], dir);
  const lines = ctxLines(read(dir, CONFIG));
  assert.deepEqual(lines.map((l) => l.split(/[:：]/)[0].replace('**', '')), ['语言', '产物检查', '连续实施', '编辑预检', 'Lombok预检', '流水线构建']);
});

test('--modules 选装模块；模块条款不受 profile 影响', (t) => {
  const dir = javaProject(t);
  run(['apply', dir, '--profile', 'standard', '--modules', 'domain-events'], dir);
  const lines = ctxLines(read(dir, CONFIG));
  assert.equal(lines.length, 7);
  assert.ok(lines.some((l) => l.startsWith('流水线构建：')));
  assert.ok(lines.some((l) => l.startsWith('事件发布完整性：')));
});

// ---------------------------------------------------------------- 按构建文件内容决定的条款

test('没用 JPA、Lombok 的 Java 项目：两条对应条款不写，选项取值来自探测，可以用 --set 改', (t) => {
  const dir = javaProject(t, { plain: true });
  const det = run(['detect', dir]);
  assert.equal(det.json.confidence, 'high');
  assert.deepEqual(det.json.options, {
    build: { value: 'maven', source: 'detect' },
    persistence: { value: 'other', source: 'detect' },
    lombok: { value: 'no', source: 'detect' },
  });
  assert.ok(det.json.candidates.find((c) => c.id === 'java').evidence.some((e) => e === 'pom.xml !~ lombok'), '没命中也在证据里说明');
  const applied = run(['apply', dir], dir);
  assert.equal(applied.status, 0);
  assert.equal(applied.json.counts.context, 10);
  const lines = ctxLines(read(dir, CONFIG));
  assert.ok(!lines.some((l) => l.startsWith('verify场景穿透：')));
  assert.ok(!lines.some((l) => l.startsWith('Lombok预检：')));
  assert.equal(run(['verify', dir], dir).json.ok, true);

  // 用户明说要用 JPA：以用户为准，即使构建文件里看不出来
  const forced = javaProject(t, { plain: true });
  const plan = run(['plan', forced, '--set', 'persistence=jpa'], forced);
  assert.equal(plan.json.options.persistence.source, 'flag');
  run(['apply', forced, '--set', 'persistence=jpa'], forced);
  assert.ok(ctxLines(read(forced, CONFIG)).some((l) => l.startsWith('verify场景穿透：')));
  assert.ok(!ctxLines(read(forced, CONFIG)).some((l) => l.startsWith('Lombok预检：')));
});

test('多模块工程：依赖声明在一层子模块的 pom 里也能探测到', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml', '<project><packaging>pom</packaging><modules><module>core</module></modules></project>\n');
  write(dir, 'core/pom.xml', POM_JPA_LOMBOK);
  write(dir, 'src/main/java/com/x/A.java');
  const r = run(['detect', dir]);
  assert.equal(r.json.confidence, 'high');
  assert.deepEqual(r.json.options, {
    build: { value: 'maven', source: 'detect' },
    persistence: { value: 'jpa', source: 'detect' },
    lombok: { value: 'yes', source: 'detect' },
  });
});

test('一个构建文件都没有：JPA、Lombok、构建工具都不猜，留给用户；没问到也不影响写入', (t) => {
  const dir = tmp(t);
  write(dir, 'src/main/java/com/x/A.java');
  write(dir, CONFIG, initDefault());
  const plan = run(['plan', dir, '--stack', 'java'], dir);
  assert.equal(plan.status, 0);
  assert.deepEqual(plan.json.hints.unresolvedOptions.map((o) => o.id), ['build', 'persistence', 'lombok']);
  run(['apply', dir, '--stack', 'java'], dir);
  const lines = ctxLines(read(dir, CONFIG));
  assert.equal(lines.length, 9);
  assert.ok(!lines.some((l) => l.startsWith('verify场景穿透：') || l.startsWith('Lombok预检：')));
  assert.deepEqual(JSON.parse(read(dir, 'openspec/bootstrap.json')).selection.options, { build: null, persistence: null, lombok: null });
});

test('资产校验：内容匹配信号要列出文件，选项不能与内置条件键重名，contains 要是合法正则', (t) => {
  const mutate = (fn) => patchedAssets(t, fn);
  const noFiles = mutate((a) => {
    const stack = readJson(path.join(a, 'stacks/java.json'));
    delete stack.detect[3].files;
    writeJson(path.join(a, 'stacks/java.json'), stack);
  });
  assert.throws(() => bs.loadAssets(noFiles), /内容匹配信号要列出要检查的文件/);
  const reserved = mutate((a) => {
    const stack = readJson(path.join(a, 'stacks/java.json'));
    stack.options.push({ id: 'profile', question: '?', choices: ['a'] });
    writeJson(path.join(a, 'stacks/java.json'), stack);
  });
  assert.throws(() => bs.loadAssets(reserved), /选项 id profile 与内置条件键重名/);
  const badRegex = mutate((a) => {
    const stack = readJson(path.join(a, 'stacks/java.json'));
    stack.detect[3].contains = 'data-jpa(';
    writeJson(path.join(a, 'stacks/java.json'), stack);
  });
  assert.throws(() => bs.loadAssets(badRegex), /不是合法正则/);
});

test('探测规则未标注 strong 时，命中任一信号即视为强信号', (t) => {
  const assets = patchedAssets(t, (a) => {
    const { strong: _ignored, ...first } = DEMO_STACK.detect[0];
    const noStrong = { ...DEMO_STACK, detect: [first, DEMO_STACK.detect[1]] };
    writeJson(path.join(a, 'stacks/demo.json'), noStrong);
  });
  const dir = tmp(t);
  write(dir, 'package.json', '{}');
  write(dir, 'src/App.vue');
  write(dir, 'vite.config.ts');
  const det = bs.detect(dir, bs.loadAssets(assets));
  assert.equal(det.confidence, 'high');
  assert.equal(det.candidates.find((c) => c.id === 'demo').strong, true);
  assert.equal(det.candidates.find((c) => c.id === 'java').strong, false);
});

test('generic 的验收方式可选：默认按测试验收，界面类项目可以改成走查', (t) => {
  const dir = tmp(t);
  write(dir, 'package.json', '{}');
  write(dir, 'src/App.vue');
  write(dir, CONFIG, initDefault());
  const byDefault = run(['plan', dir, '--stack', 'generic'], dir);
  assert.equal(byDefault.json.verifyMode, 'tests');
  assert.deepEqual(byDefault.json.options, { verify_mode: { value: 'tests', source: 'default' } });
  const walk = run(['apply', dir, '--stack', 'generic', '--set', 'verify_mode=walkthrough'], dir);
  assert.equal(walk.status, 0);
  assert.equal(walk.json.verifyMode, 'walkthrough');
  const tasks = ruleLines(read(dir, CONFIG), 'tasks');
  assert.equal(tasks.length, 1);
  assert.match(tasks[0], /行为分组：.*走查/);
  assert.doesNotMatch(tasks[0], /TDD/);
  assert.equal(run(['verify', dir], dir).json.ok, true, 'verify 按记录的验收方式重新组合');
  assert.match(run(['plan', dir, '--stack', 'java', '--set', 'verify_mode=walkthrough'], dir).stderr, /技术栈 java 没有选项 verify_mode/, '验收方式只有 generic 让用户选');
});

test('--language 替换语言占位符', (t) => {
  const dir = javaProject(t);
  run(['apply', dir, '--language', 'English'], dir);
  assert.ok(ctxLines(read(dir, CONFIG)).includes('语言：所有产出物必须使用English.'));
  assert.equal(ruleLines(read(dir, CONFIG), 'specs')[0], '使用 Given/When/Then 格式，关键字保留英文，其余使用English.');
});

test('init 时用 --language English 初始化的项目被识别为默认配置，语言沿用 English', (t) => {
  const dir = javaProject(t, { config: 'openspec-init-default-en.yaml' });
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.state.config, 'default');
  assert.equal(plan.json.config.mode, 'write');
  assert.equal(plan.json.language, 'English');
  run(['apply', dir], dir);
  const lines = ctxLines(read(dir, CONFIG));
  assert.equal(lines.length, 12);
  assert.ok(!lines.some((l) => l.startsWith('Language:')), 'CLI 写的语言声明被本技能的语言规则取代，不留两套');
});

test('未知的技术栈、模块、选项取值都会报错', (t) => {
  const dir = javaProject(t);
  assert.match(run(['plan', dir, '--stack', 'nope'], dir).stderr, /未知技术栈 nope/);
  assert.match(run(['plan', dir, '--modules', 'nope'], dir).stderr, /未知模块 nope/);
  assert.match(run(['plan', dir, '--set', 'build=x'], dir).stderr, /选项 build 不接受 x/);
  assert.match(run(['plan', dir, '--set', 'persistence=x'], dir).stderr, /选项 persistence 不接受 x/);
  assert.match(run(['plan', dir, '--set', 'nope=1'], dir).stderr, /没有选项 nope/);
  assert.match(run(['plan', dir, '--profile', 'huge'], dir).stderr, /--profile 只接受/);
  assert.equal(run(['plan', dir, '--stack', 'generic'], dir).json.counts.context, 9, 'generic 只有基础集（没有 Java 编辑预检和 verify 穿透这两条栈包条款）');
});

// ---------------------------------------------------------------- 合并模式

test('已有自定义配置：merge 模式，保留项目条目，只补缺失项，不动 operations 段', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, CUSTOM);
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.config.mode, 'merge');
  assert.equal(plan.json.profile, 'standard', '已有自定义配置的项目默认 standard');
  assert.equal(plan.json.init.needed, false);
  const applied = run(['apply', dir], dir);
  assert.equal(applied.status, 0);
  const text = read(dir, CONFIG);
  const lines = ctxLines(text);
  assert.equal(lines[0], '项目红线：订单金额必须用 BigDecimal.', '项目自己的 context 行原样保留');
  assert.equal(lines[1], '语言：所有产出物必须使用简体中文.');
  assert.equal(lines.length, 6, '项目 2 行 + 基础集与 Maven 4 行');
  assert.equal(ruleLines(text, 'proposal')[0], '提案必须写明回滚方案.', '项目自己的规则排在前面，原样保留');
  assert.equal(ruleLines(text, 'proposal').length, 3);
  assert.match(ruleLines(text, 'proposal')[1], /影响分析：.*复用已有探索/);
  assert.equal(ruleLines(text, 'tasks')[0], '每个任务不超过半天.');
  assert.equal(ruleLines(text, 'tasks').length, 6);
  assert.equal(ruleLines(text, 'specs').length, 2, '缺失的 artifact 键被新建');
  assert.equal(ruleLines(text, 'design').length, 6);
  assert.match(text, /operations:\n  apply:\n    guidance:\n      - Keep test summaries concise\n?$/, '无关段落原样保留');
  assert.deepEqual(actions(applied.json.changes.context), { '语言：所有产出物': 'keep', '产物检查：': 'add', '连续实施：': 'add', '编辑预检：': 'add', '流水线构建：': 'add' });
});

test('已有同名条目但写法不同、且不是本技能写的：不替项目做决定', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, CUSTOM.replace('  项目红线：', '  编辑预检：先跑 gofmt。\n  项目红线：'));
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.config.changes.context.find((c) => c.key === '编辑预检：').action, 'keep-unmanaged');
  run(['apply', dir], dir);
  assert.ok(ctxLines(read(dir, CONFIG)).includes('编辑预检：先跑 gofmt。'));
  assert.ok(!ctxLines(read(dir, CONFIG)).some((l) => l.includes('Lombok')));
});

test('generic 合并界面项目配置：走查保留自定义任务规则，默认测试验收会补充 TDD 规则', (t) => {
  const dir = tmp(t);
  const tasks = ['Tasks should be small enough to complete in one session.', '每个页面都要验证空状态.'];
  write(dir, CONFIG, ['schema: spec-driven', 'rules:', '  tasks:', ...tasks.map((line) => '    - ' + line), ''].join('\n'));
  const byDefault = run(['plan', dir, '--stack', 'generic'], dir);
  assert.deepEqual(
    byDefault.json.config.changes.rules.tasks.filter((c) => c.action === 'add').map((c) => c.key),
    ['行为组 TDD：', '验证范围：', '风险复验：', '场景映射：'],
  );

  const args = [dir, '--stack', 'generic', '--set', 'verify_mode=walkthrough'];
  const applied = run(['apply', ...args], dir);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(applied.json.configMode, 'merge');
  assert.deepEqual(ruleLines(read(dir, CONFIG), 'tasks'), tasks);
  assert.deepEqual(run(['plan', ...args], dir).json.config.diff, []);
});

test('对当前技术栈没有内容的模块：提示且不写入', (t) => {
  const dir = tmp(t);
  write(dir, CONFIG, initDefault());
  const applied = run(['apply', dir, '--assets', demoAssets(t), '--stack', 'demo', '--modules', 'domain-events'], dir);
  assert.equal(applied.status, 0);
  assert.equal(applied.json.selection.stack, 'demo');
  assert.ok(applied.json.warnings.some((w) => /模块 domain-events 对技术栈 demo 没有内容/.test(w)));
  assert.ok(!ctxLines(read(dir, CONFIG)).some((l) => l.startsWith('事件发布完整性：')));
});

test('配置里完全没有 context / rules 键时补上', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, 'schema: spec-driven\noperations:\n  apply:\n    guidance:\n      - 自己的指导\n');
  run(['apply', dir, '--profile', 'standard'], dir);
  const text = read(dir, CONFIG);
  assert.match(text, /^schema: spec-driven\n\ncontext: \|\n {2}语言/m);
  assert.equal(ctxLines(text).length, 5);
  const parsed = bs.parseConfig(text);
  assert.equal(parsed.rules.order.join(','), 'proposal,specs,design,tasks');
  assert.match(parsed.rules.artifacts.tasks.items.at(-1).text, /场景映射：.*边界/);
  assert.match(text, /  apply:\n    guidance:\n      - 自己的指导\n/, '无关段落保留');
});

test('CRLF 文件写回后仍是 CRLF；没有结尾换行的文件补上结尾换行', (t) => {
  const crlf = tmp(t);
  write(crlf, 'pom.xml');
  write(crlf, CONFIG, CUSTOM.replaceAll('\n', '\r\n'));
  run(['apply', crlf], crlf);
  const text = read(crlf, CONFIG);
  assert.ok(text.includes('\r\n') && !/[^\r]\n/.test(text), '全部是 CRLF');
  const noEol = tmp(t);
  write(noEol, 'pom.xml');
  write(noEol, CONFIG, CUSTOM.trimEnd());
  run(['apply', noEol], noEol);
  assert.ok(read(noEol, CONFIG).endsWith('\n'));
  assert.ok(!read(noEol, CONFIG).includes('\r'), 'LF 文件不会被改成 CRLF');
});

test('脚本看不懂的布局（流式写法、锚点）：plan 给出参照内容，apply 退出码 2 且不改文件', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  const original = 'schema: spec-driven\nrules:\n  proposal: ["a", "b"]\n';
  write(dir, CONFIG, original);
  const plan = run(['plan', dir], dir);
  assert.equal(plan.status, 0);
  assert.equal(plan.json.config.mode, 'manual');
  assert.ok(plan.json.config.problems.some((p) => /逐条列表/.test(p.message)));
  assert.ok(plan.json.config.content.includes('分级模板优先'), '手动合并的参照内容');
  assert.ok(plan.json.config.items.context.length >= 4);
  const applied = run(['apply', dir], dir);
  assert.equal(applied.status, 2);
  assert.match(applied.stderr, /无法自动合并/);
  assert.equal(read(dir, CONFIG), original);
  assert.equal(exists(dir, 'openspec/bootstrap.json'), false, '失败时不留半成品');
});

test('与本次改动无关的 artifact 用了流式写法，不阻塞合并', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, 'schema: spec-driven\nrules:\n  custom: ["a"]\n  proposal:\n    - 自己的规则.\n');
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.config.mode, 'merge');
  run(['apply', dir], dir);
  const text = read(dir, CONFIG);
  assert.match(text, /  custom: \["a"\]/);
  assert.equal(ruleLines(text, 'proposal').length, 3);
});

test('--replace 整体替换自定义配置，无关段落带走', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, CUSTOM);
  const plan = run(['plan', dir, '--replace'], dir);
  assert.equal(plan.json.config.mode, 'replace');
  assert.equal(actions(plan.json.config.changes.context)['语言：所有产出物'], 'replace');
  run(['apply', dir, '--replace'], dir);
  const text = read(dir, CONFIG);
  assert.ok(!text.includes('项目红线'));
  assert.ok(!text.includes('提案必须写明回滚方案'));
  assert.match(text, /operations:\n  apply:/);
});

test('schema 不是 spec-driven 时拒绝', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, 'schema: propose\n');
  const r = run(['plan', dir], dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /只支持 spec-driven/);
});

// ---------------------------------------------------------------- 升级

function patchedAssets(t, mutate) {
  const dir = tmp(t);
  fs.cpSync(ASSETS, dir, { recursive: true });
  mutate(dir);
  return dir;
}
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, data) => fs.writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`);

test('资产更新后重跑：项目没改过的条目被更新，项目改过的保留并提示', (t) => {
  const dir = javaProject(t);
  const first = run(['apply', dir], dir);
  assert.equal(first.status, 0);
  // 项目自己改了一行本技能写入的条款
  const edited = read(dir, CONFIG).replace('apply纪律：实施阶段', 'apply纪律（项目调整版）：实施阶段');
  write(dir, CONFIG, edited);
  const assets = patchedAssets(t, (a) => {
    const ctx = readJson(path.join(a, 'base/context.json'));
    ctx.find((i) => i.key === '连续实施：').text += '（v2 补充）';
    writeJson(path.join(a, 'base/context.json'), ctx);
    const rules = readJson(path.join(a, 'base/rules.json'));
    rules.design.find((i) => i.key === '判级素材').text = `${rules.design.find((i) => i.key === '判级素材').text}（v2）`;
    writeJson(path.join(a, 'base/rules.json'), rules);
  });
  const plan = run(['plan', dir, '--assets', assets], dir);
  assert.equal(plan.json.config.mode, 'merge');
  assert.equal(actions(plan.json.config.changes.context)['连续实施：'], 'update');
  assert.equal(actions(plan.json.config.changes.context)['apply纪律：'], 'conflict');
  assert.equal(actions(plan.json.config.changes.rules.design)['判级素材'], 'update');
  const applied = run(['apply', dir, '--assets', assets], dir);
  assert.equal(applied.status, 0);
  assert.ok(applied.json.warnings.some((w) => /apply纪律：.*项目后来改过/.test(w)), '冲突条目在结果里点名');
  const text = read(dir, CONFIG);
  assert.ok(ctxLines(text).some((l) => l.startsWith('连续实施：') && l.endsWith('（v2 补充）')));
  assert.ok(ctxLines(text).some((l) => l.startsWith('apply纪律（项目调整版）')), '项目改过的版本保留');
  assert.ok(ruleLines(text, 'design')[1].endsWith('（v2）'));
});

test('切换 profile / 模块后，之前写入的条目仍被跟踪，能继续更新', (t) => {
  const dir = javaProject(t);
  run(['apply', dir, '--modules', 'domain-events'], dir);
  run(['apply', dir, '--profile', 'standard', '--modules', 'none'], dir);
  let answers = JSON.parse(read(dir, 'openspec/bootstrap.json'));
  assert.ok(answers.managed.context['apply纪律：'], '降档后不会丢掉对 full 档条款的跟踪');
  assert.ok(answers.managed.context['事件发布完整性：']);
  const assets = patchedAssets(t, (a) => {
    const ctx = readJson(path.join(a, 'base/context.json'));
    ctx.find((i) => i.key === 'verify后审查：').text += '（v2）';
    writeJson(path.join(a, 'base/context.json'), ctx);
    const mod = readJson(path.join(a, 'modules/domain-events.json'));
    mod.context[0].text += '（v2）';
    writeJson(path.join(a, 'modules/domain-events.json'), mod);
  });
  // 切回 full + 模块：降档期间没删掉的条款仍在跟踪，所以能更新而不是被当成项目自有条目
  const plan = run(['plan', dir, '--assets', assets, '--profile', 'full', '--modules', 'domain-events'], dir);
  assert.equal(actions(plan.json.config.changes.context)['verify后审查：'], 'update');
  assert.equal(actions(plan.json.config.changes.context)['事件发布完整性：'], 'update');
  run(['apply', dir, '--assets', assets, '--profile', 'full', '--modules', 'domain-events'], dir);
  const lines = ctxLines(read(dir, CONFIG));
  assert.ok(lines.some((l) => l.startsWith('verify后审查：') && l.endsWith('（v2）')));
  assert.ok(lines.some((l) => l.startsWith('事件发布完整性：') && l.endsWith('（v2）')));
});

// ---------------------------------------------------------------- 校验与模板

test('verify：装好后通过；被删报缺失；被项目改过单列出来', (t) => {
  const dir = javaProject(t);
  const none = run(['verify', dir], dir);
  assert.equal(none.status, 1);
  assert.match(none.json.checks[0].detail, /找不到 openspec\/bootstrap\.json.*apply/);
  run(['apply', dir], dir);
  const ok = run(['verify', dir], dir);
  assert.equal(ok.json.ok, true);
  write(dir, CONFIG, read(dir, CONFIG).replace(/^    - 如需修改现有文件、数据库表或对外接口.*\n/m, '').replace('诊断纪律：实施中', '诊断纪律（改过）：实施中'));
  const bad = run(['verify', dir], dir);
  assert.equal(bad.status, 1);
  const config = bad.json.checks.find((c) => c.id === 'config');
  assert.deepEqual(config.missing, ['rules.proposal 缺少「如需修改现有文件」']);
  assert.deepEqual(config.modifiedByProject, ['context「诊断纪律：」']);
});

test('模板被项目改过时保留，--replace 才恢复', (t) => {
  const dir = javaProject(t);
  run(['apply', dir], dir);
  write(dir, 'openspec/templates/design-small.md', '# 项目改过的模板\n');
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.templates.find((x) => x.file.endsWith('design-small.md')).action, 'conflict');
  assert.ok(plan.json.warnings.some((w) => /被项目改过/.test(w)));
  run(['apply', dir], dir);
  assert.equal(read(dir, 'openspec/templates/design-small.md'), '# 项目改过的模板\n');
  run(['apply', dir, '--replace'], dir);
  assert.notEqual(read(dir, 'openspec/templates/design-small.md'), '# 项目改过的模板\n');
});

test('模板更新：项目没改过的模板随资产更新', (t) => {
  const dir = javaProject(t);
  run(['apply', dir], dir);
  const assets = patchedAssets(t, (a) => fs.appendFileSync(path.join(a, 'templates/design-medium.md'), '\n<!-- v2 -->\n'));
  const plan = run(['plan', dir, '--assets', assets], dir);
  assert.equal(plan.json.templates.find((x) => x.file.endsWith('design-medium.md')).action, 'update');
});

// ---------------------------------------------------------------- 规则组合

test('Java full 启用领域事件模块后，保留 JPA、Lombok 和分级设计规则', (t) => {
  const dir = javaProject(t);
  const applied = run(['apply', dir, '--profile', 'full', '--modules', 'domain-events'], dir);
  assert.equal(applied.status, 0, applied.stderr);
  const text = read(dir, CONFIG);
  const lines = ctxLines(text);
  assert.ok(lines.some((line) => line.startsWith('事件发布完整性：') && line.includes('批量变体')));
  assert.ok(lines.some((line) => line.startsWith('verify场景穿透：') && line.includes('JpaRepository')));
  assert.ok(lines.some((line) => line.startsWith('Lombok预检：') && line.includes('staticName')));
  assert.ok(ruleLines(text, 'proposal').some((line) => line.includes('现有文件、数据库表或对外接口')));
  assert.ok(ruleLines(text, 'specs').some((line) => line.includes('Given/When/Then')));
  assert.ok(ruleLines(text, 'design').some((line) => line.includes('单张表或集合')));
  assert.ok(ruleLines(text, 'tasks').some((line) => line.includes('行为组 TDD：')));
});

test('不同技术栈、档位和选装模块的规则键唯一，条件规则仅在匹配时生效', () => {
  const assets = bs.loadAssets(ASSETS);
  const stacks = [...assets.stacks, bs.GENERIC_STACK];
  const optionSets = {
    java: [{}, { persistence: 'jpa', lombok: 'yes' }],
    generic: [{ verify_mode: 'tests' }, { verify_mode: 'walkthrough' }],
  };
  assert.deepEqual(Object.keys(optionSets).sort(), stacks.map((s) => s.id).sort(), '新增技术栈时要在这里补上它的选项组合');
  const allModules = assets.modules.map((m) => m.id);
  let combos = 0;
  for (const stackDef of stacks) {
    for (const profile of ['standard', 'full']) {
      for (const modules of [[], allModules]) {
        for (const options of optionSets[stackDef.id]) {
          combos += 1;
          const sel = {
            stack: stackDef.id, stackDef, profile, modules,
            moduleDefs: modules.map((id) => assets.modules.find((m) => m.id === id)),
            language: '简体中文', options, verify_mode: options.verify_mode ?? stackDef.verify_mode ?? 'tests',
          };
          const comp = bs.compose(sel, assets);
          const scenario = JSON.stringify({ stack: sel.stack, profile, modules, options });
          for (const items of [comp.context, ...Object.values(comp.rules)]) {
            assert.equal(new Set(items.map((i) => i.key)).size, items.length, scenario);
          }
          const keys = new Set(comp.context.map((i) => i.key));
          assert.equal(keys.has('事件发布完整性：'), modules.includes('domain-events'), scenario);
          assert.equal(keys.has('Lombok预检：'), options.lombok === 'yes', scenario);
          assert.equal(keys.has('verify场景穿透：'), profile === 'full' && options.persistence === 'jpa', scenario);
          assert.equal(comp.rules.tasks.some((i) => i.key === '行为组 TDD：'), sel.verify_mode === 'tests', scenario);
        }
      }
    }
  }
  assert.equal(combos, 16);
});

test('切换技术栈时提示：旧栈的条款不会被删除，两套会并存', (t) => {
  const dir = javaProject(t);
  run(['apply', dir], dir);
  const switched = run(['apply', dir, '--assets', demoAssets(t), '--stack', 'demo', '--profile', 'standard'], dir);
  assert.equal(switched.status, 0);
  assert.ok(switched.json.warnings.some((w) => /技术栈从 java 改为 demo/.test(w)));
  assert.equal(ruleLines(read(dir, CONFIG), 'tasks').length, 6, '不删除是设计如此，所以必须在提示里说清楚');
});

test('规则列表里的注释、引号条目、跨行条目，以及无关 artifact 的流式写法，都不阻塞合并', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  const custom = [
    'schema: spec-driven',
    'context: |',
    '  项目红线：x.',
    '  语言：所有产出物必须使用简体中文.',
    'rules:',
    '  proposal:',
    '    # 说明',
    '    - 提案必须写明回滚方案.',
    '    - "带冒号: 的规则"',
    "    - '单引号规则'",
    '    - "跨行',
    '      的条目"',
    '  tasks:',
    '    - 每个任务不超过半天.',
    '  custom: ["流式"]',
    '',
  ].join('\n');
  write(dir, CONFIG, custom);
  const plan = run(['plan', dir], dir);
  assert.equal(plan.json.config.mode, 'merge');
  assert.equal(run(['apply', dir], dir).status, 0);
  const text = read(dir, CONFIG);
  for (const line of ['    # 说明', '    - "带冒号: 的规则"', "    - '单引号规则'", '  custom: ["流式"]']) {
    assert.ok(text.includes(line), `原样保留：${line}`);
  }
  assert.ok(text.includes('    - "跨行\n      的条目"'), '跨行条目原样保留');
  assert.deepEqual(ruleLines(text, 'proposal').slice(0, 4), ['提案必须写明回滚方案.', '带冒号: 的规则', '单引号规则', '跨行 的条目']);
  assert.equal(ruleLines(text, 'proposal').length, 6);
});

test('折叠块里追加多行时，每行前面空一行，才不会并成一段', (t) => {
  const dir = tmp(t);
  write(dir, 'pom.xml');
  write(dir, CONFIG, 'schema: spec-driven\ncontext: >-\n  自己的一行.\nrules:\n  proposal: []\n');
  run(['apply', dir, '--profile', 'standard'], dir);
  const text = read(dir, CONFIG);
  const block = text.slice(text.indexOf('context: >-'), text.indexOf('rules:')).split('\n').slice(1, -1);
  const content = block.map((l, i) => ({ l, i })).filter((x) => x.l.trim() !== '');
  assert.equal(content.length, 6, '项目原有 1 行 + 基础集与 Maven 5 行');
  for (const { i } of content.slice(1)) assert.equal(block[i - 1], '', '每一行前面是空行');
  assert.equal(ctxLines(text)[0], '自己的一行.');
});

// ---------------------------------------------------------------- 纯函数

test('yamlScalar：能裸写就裸写，否则用双引号形式', () => {
  assert.equal(bs.yamlScalar('Tasks should be small enough.'), 'Tasks should be small enough.');
  assert.equal(bs.yamlScalar('TDD 中\'红\'的部分'), 'TDD 中\'红\'的部分');
  assert.equal(bs.yamlScalar('**加粗开头**'), '"**加粗开头**"');
  assert.equal(bs.yamlScalar('key: value'), '"key: value"');
  assert.equal(bs.yamlScalar('# 注释开头'), '"# 注释开头"');
  assert.equal(bs.yamlScalar('结尾是冒号:'), '"结尾是冒号:"');
  assert.equal(bs.yamlScalar('引号" inside'), '引号" inside', '中间的引号在裸标量里是合法的');
});

test('unifiedDiff：空变更返回空数组，其余带 hunk 头', () => {
  assert.deepEqual(bs.unifiedDiff(['a', 'b'], ['a', 'b']), []);
  const d = bs.unifiedDiff(['schema: x'], ['schema: x', 'context: |', '  a']);
  assert.equal(d[0], '--- a/openspec/config.yaml');
  assert.equal(d[1], '+++ b/openspec/config.yaml');
  assert.equal(d[2], '@@ -1 +1,3 @@');
  assert.deepEqual(d.slice(3), [' schema: x', '+context: |', '+  a']);
});

test('parseConfig：单行 context、折叠块、空列表、注释都能认', () => {
  const inline = bs.parseConfig('schema: spec-driven\ncontext: "一句话"\n');
  assert.equal(inline.context.inline, true);
  assert.equal(inline.context.items[0].text, '一句话');
  const folded = bs.parseConfig('schema: spec-driven\ncontext: >-\n  第一段\n\n  第二段\nrules:\n  tasks: []\n');
  assert.deepEqual(folded.context.items.map((i) => i.text), ['第一段', '第二段']);
  assert.deepEqual(folded.rules.artifacts.tasks.items, []);
  assert.equal(folded.rules.artifacts.tasks.emptyFlow, true);
  const merge = bs.mergeConfig(folded, { context: [{ key: '新增', text: '新增：一行' }], rules: { proposal: [], specs: [], design: [], tasks: [{ key: 'T', text: 'T 一条' }] } }, null);
  assert.equal(merge.blocked, false);
  assert.equal(merge.text, 'schema: spec-driven\ncontext: >-\n  第一段\n\n  第二段\n\n  新增：一行\nrules:\n  tasks:\n    - T 一条\n');
  const multi = bs.parseConfig('schema: spec-driven\nrules:\n  proposal:\n    - "跨行\n      的条目"\n');
  assert.equal(multi.rules.artifacts.proposal.items[0].text, '跨行 的条目');
});

// ---------------------------------------------------------------- 真实消费方

const openspecVersion = bs.runOpenSpec(['--version'], process.cwd());
const openspecAvailable = openspecVersion.status === 0 && /\d+\.\d+/.test(openspecVersion.stdout);

test('OpenSpec CLI 能原样读回写入和合并后的配置（本机没装 openspec 时跳过）', { skip: openspecAvailable ? false : '本机没有 openspec CLI' }, (t) => {
  const root = tmp(t);
  // OpenSpec 的用户级配置目录也指到临时目录，测试不碰本机的真实配置
  const env = { ...process.env, USERPROFILE: root, HOME: root };
  const project = path.join(root, 'proj');
  write(project, 'pom.xml', POM_JPA_LOMBOK);
  write(project, 'src/main/java/A.java');
  const cli = (args) => bs.runOpenSpec(args, project, env);
  assert.equal(cli(['init', project, '--tools', 'none', '--no-copilot-cloud', '--no-animation']).status, 0);
  assert.equal(run(['apply', project], project, env).status, 0);
  assert.equal(run(['apply', project, '--modules', 'domain-events'], project, env).status, 0, '第二次是在已有配置上合并');
  assert.equal(cli(['new', 'change', 'demo']).status, 0);
  const verify = run(['verify', project, '--change', 'demo'], project, env);
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.json.ok, true);
  assert.deepEqual(
    verify.json.checks.find((c) => c.id === 'openspec-cli').delivered.map((d) => `${d.artifact} ${d.delivered}/${d.expected}`),
    ['proposal 2/2', 'specs 2/2', 'design 6/6', 'tasks 5/5', 'apply 13/13'],
  );
});

test('升级 1.x 管理的规则，保留改写条目并提示，第二次执行没有新增或覆盖', (t) => {
  const dir = javaProject(t);
  const v1 = patchedAssets(t, (a) => {
    for (const file of ['context', 'rules']) {
      const target = path.join(a, 'base', file + '.json');
      const data = readJson(target);
      const items = Array.isArray(data) ? data : Object.values(data).flat();
      for (const it of items.filter((item) => item.previousKey)) {
        it.key = it.previousKey;
        it.text = it.key + ' 旧版规则';
        delete it.previousKey;
      }
      writeJson(target, data);
    }
  });
  assert.equal(run(['apply', dir, '--assets', v1], dir).status, 0);
  const old = read(dir, CONFIG).replace('对应的类/接口 旧版规则', '对应的类/接口 项目定制');
  write(dir, CONFIG, old);
  const plan = run(['plan', dir], dir).json;
  assert.equal(read(dir, CONFIG), old);
  assert.equal(actions(plan.config.changes.context)['连续实施：'], 'update');
  assert.equal(actions(plan.config.changes.rules.tasks)['行为组 TDD：'], 'update');
  assert.equal(actions(plan.config.changes.rules.tasks)['风险复验：'], 'conflict');
  const first = run(['apply', dir], dir);
  assert.equal(first.status, 0);
  assert.ok(first.json.warnings.some((w) => w.includes('对应的类/接口')));
  const updated = read(dir, CONFIG);
  assert.match(updated, /对应的类\/接口 项目定制/);
  assert.doesNotMatch(updated, /旧版规则/);
  assert.match(updated, /行为组 TDD：.*参数化/);
  assert.equal(ruleLines(updated, 'tasks').length, 5);
  assert.deepEqual(run(['plan', dir], dir).json.config.diff, []);
  assert.equal(run(['apply', dir], dir).status, 0);
  assert.equal(read(dir, CONFIG), updated);
  const check = run(['verify', dir], dir).json.checks.find((x) => x.id === 'config');
  assert.ok(check.modifiedByProject.some((key) => key.includes('风险复验')));
  const c=plan.conflicts.find(c=>c.previousKey==='对应的类/接口');
  assert.ok(c);
  write(dir,'migrate.json',JSON.stringify({rules:[{...c,choice:'replace'}]}));
  const res=run(['apply',dir,'--decisions',path.join(dir,'migrate.json')]);
  assert.equal(res.status,0,res.stderr);
  assert.doesNotMatch(read(dir,CONFIG),/对应的类\/接口 项目定制/);
  assert.deepEqual(run(['plan',dir]).json.conflicts,[]);
  assert.equal(run(['verify',dir]).status,0);
});

test('Gradle 不引入 Maven 入口，测试模式与走查模式独立', (t) => {
  const dir = tmp(t);
  write(dir, 'build.gradle', 'plugins {}');
  write(dir, CONFIG, initDefault());
  const out = run(['apply', dir, '--stack', 'java'], dir);
  assert.equal(out.status, 0);
  assert.doesNotMatch(read(dir, CONFIG), /maven-init/);
  assert.match(read(dir, CONFIG), /行为组 TDD：/);
});

test('resolve selected conflicts, remember custom decisions and reject stale choices',t=>{
  const dir=javaProject(t);
  run(['apply',dir]);
  const original=read(dir,CONFIG);
  write(dir,CONFIG,original.replace('apply纪律：','apply纪律：custom ').replace('连续实施：','连续实施：local '));
  const {conflicts}=run(['plan',dir]).json;
  assert.equal(conflicts.length,2);
  const rules=conflicts.map(({id,currentHash,proposedHash,proposed})=>({id,currentHash,proposedHash,
    ...(id.includes('apply纪律')?{choice:'replace'}:{choice:'merge',text:proposed+' 项目红线'})}));
  write(dir,'decision.json',JSON.stringify({rules}));
  const args=[dir,'--decisions',path.join(dir,'decision.json')];
  assert.equal(run(['apply',...args]).status,0);
  assert.equal(read(dir,CONFIG),original.replace(conflicts.find(c=>c.id.includes('连续实施')).proposed,m=>m+' 项目红线'));
  assert.deepEqual(run(['plan',dir]).json.conflicts,[]);
  const before=read(dir,'openspec/bootstrap.json');
  assert.equal(run(['apply',...args]).status,1);
  assert.equal(read(dir,'openspec/bootstrap.json'),before);
  write(dir,CONFIG,read(dir,CONFIG).replace('项目红线','已修改'));
  assert.equal(run(['plan',dir]).json.conflicts.length,1);
});

test('dev compose is opt-in, reproducible and protects project files',t=>{
  const dir=javaProject(t);
  write(dir,'src/main/resources/application.yml','url: jdbc:mysql://localhost/db');
  const plan=run(['plan',dir]).json;
  assert.deepEqual(plan.devCompose.recommended,['mysql']);
  assert.equal(plan.devCompose.status,'ASK');
  const file='docker/docker-compose.yml';
  write(dir,'choose.json',JSON.stringify({devCompose:{choice:'generate',services:['mysql','redis']}}));
  const args=[dir,'--decisions',path.join(dir,'choose.json')];
  assert.equal(run(['plan',...args]).json.devCompose.changes.length,4);
  assert.equal(exists(dir,file),false);
  assert.equal(run(['apply',...args]).status,0);
  assert.match(read(dir,file),/redis:7-alpine/);
  assert.match(read(dir,file),/127\.0\.0\.1/);
  assert.deepEqual(run(['apply',...args]).json.devCompose.changes,[]);
  write(dir,file,'services: {}');
  assert.equal(run(['apply',...args]).json.devCompose.status,'MODIFIED');
  assert.equal(read(dir,file),'services: {}');
});

test('retained rule can be revisited, replaced and verified against its exact content',t=>{
  const dir=javaProject(t);
  run(['apply',dir]);
  const before=read(dir,CONFIG);
  write(dir,CONFIG,before.replace('风险复验：','风险复验：项目定制 '));
  const [c]=run(['plan',dir]).json.conflicts;
  const args=[dir,'--decisions',path.join(dir,'decision.json')];
  for(const choice of ['keep','replace']){
    write(dir,'decision.json',JSON.stringify({rules:[{...c,choice}]}));
    assert.equal(run(['apply',...args]).status,0);
    assert.deepEqual(run(['plan',dir]).json.conflicts,[]);
  }
  assert.equal(read(dir,CONFIG),before);
  write(dir,CONFIG,before.replace('风险复验：','风险复验：已变更 '));
  assert.equal(run(['verify',dir]).status,1);
});

test('skip remembers only the same set of recommended services',t=>{
  const dir=javaProject(t);
  write(dir,'src/main/resources/application.yml','url: jdbc:mysql://localhost/db');
  write(dir,'choose.json',JSON.stringify({devCompose:{choice:'skip'}}));
  run(['apply',dir,'--decisions',path.join(dir,'choose.json')]);
  assert.equal(run(['plan',dir]).json.devCompose.status,'SKIPPED');
  write(dir,'src/main/resources/application.yml','redis: {}');
  assert.equal(run(['plan',dir]).json.devCompose.status,'ASK');
  assert.equal(exists(dir,'docker'),false);
});

test('managed development services require confirmation after project dependencies expand',t=>{
  const dir=javaProject(t);
  write(dir,'src/main/resources/application.properties','spring.datasource.url=jdbc:mysql://localhost/db');
  write(dir,'choose.json',JSON.stringify({devCompose:{choice:'generate',services:['mysql']}}));
  const args=[dir,'--decisions',path.join(dir,'choose.json')];
  run(['apply',...args]);
  const file='docker/docker-compose.yml';
  const before=read(dir,file);
  write(dir,'src/main/resources/application.properties','spring.datasource.url=jdbc:mysql://localhost/db\nspring.data.redis.host=localhost');
  assert.equal(run(['apply',dir]).json.devCompose.status,'REVIEW');
  assert.equal(read(dir,file),before);
  run(['apply',...args]);
  assert.equal(run(['plan',dir]).json.devCompose.status,'READY');
});
