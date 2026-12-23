#!/usr/bin/env node
/**
 * openspec-bootstrap 的确定性部分：探测技术栈、生成计划、写入项目、校验结果。
 *
 * 用法：
 *   node bootstrap.mjs detect  <项目路径>
 *   node bootstrap.mjs plan    <项目路径> [选项]
 *   node bootstrap.mjs apply   <项目路径> [选项]
 *   node bootstrap.mjs verify  <项目路径> [--change <change 名>]
 *
 * 约定：
 *   - 结果以 JSON 输出到 stdout，错误输出到 stderr；不提问、不等待输入。
 *   - plan 不写文件。apply 写 OpenSpec 配置、模板、选择记录及兼容的测试适配。
 *   - 退出码：0 成功；1 参数或输入有误；2 配置布局无法自动处理，需要手动合并。
 *
 * 零依赖。Node.js 22.20+（与 OpenSpec CLI 的要求一致）。
 */

import {development} from './development.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const VERSION = '2.3.0';
export const DEFAULT_ASSETS_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'assets');
export const RULE_ARTIFACTS = ['proposal', 'specs', 'design', 'tasks'];
export const CONFIG_REL = 'openspec/config.yaml';
export const ANSWERS_REL = 'openspec/bootstrap.json';
export const TEMPLATES_REL = 'openspec/templates';

const PROFILES = ['standard', 'full'];
const MANAGED_TOP_KEYS = new Set(['schema', 'context', 'rules']);
/** compose 里内置的条件键；栈选项不能与它们重名（verify_mode 除外，它的取值就是验收方式）。 */
const RESERVED_OPTION_IDS = new Set(['stack', 'profile', 'options', 'modules', 'language']);
const SCAN_IGNORE = new Set([
  '.git', 'node_modules', 'dist', 'build', 'target', '.gradle', '.idea', '.vscode', 'vendor', 'coverage',
  '.next', '.nuxt', 'out', '__pycache__', '.venv', 'venv', '.tox', 'openspec', '.claude', '.agents', '.zcode', '.codex',
]);

/** 没有匹配到技术栈包时的兜底：只装基础集。 */
export const GENERIC_STACK = {
  id: 'generic',
  label: '通用（不带技术栈条款）',
  maturity: 'stable',
  summary: '没有匹配到技术栈包，或项目尚未选定技术栈：只装基础集。',
  options: [
    {
      id: 'verify_mode',
      question: '这个项目怎么验收：跑自动化测试，还是人工走查？',
      choices: ['tests', 'walkthrough'],
      default: 'tests',
    },
  ],
  template_vars: {},
  context: [],
  rules: {},
  commands: {},
  notes: [
    '确认技术栈后用 --stack <id> 重跑，会增量补上对应栈包的条款，已有条目不会重复写入。',
    '界面类项目（网页、小程序、App）按走查验收时加 --set verify_mode=walkthrough，tasks 规则就不按严格 TDD 规划。',
  ],
};

export class CliError extends Error {
  constructor(message, code = 1, details = null) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------- 小工具

function readText(file) {
  const text = fs.readFileSync(file, 'utf8');
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file+'.tmp-'+crypto.randomUUID();
  fs.writeFileSync(tmp, text, {encoding:'utf8',flag:'wx'});
  fs.renameSync(tmp, file);
}

function sha16(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function leadingSpaces(line) {
  let i = 0;
  while (i < line.length && line[i] === ' ') i += 1;
  return i;
}

function splitLines(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 去掉 YAML 单值两侧的引号（只用于比较，不用于回写）。 */
function unquote(value) {
  if (value.length >= 2 && value.at(-1) === value[0] && (value[0] === '"' || value[0] === "'")) {
    if (value[0] === '"') {
      try {
        return JSON.parse(value);
      } catch {
        return value.slice(1, -1);
      }
    }
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

/** 规则条目作为 YAML 列表项输出：能用裸标量就用，否则用双引号形式。 */
export function yamlScalar(text) {
  const unsafe = /^[-?:,[\]{}#&*!|>'"%@`]/.test(text) || /: | #/.test(text) || /:[ \t]*$/.test(text)
    || /[\t\r\n]/.test(text) || text !== text.trim();
  return unsafe ? JSON.stringify(text) : text;
}

function renderVars(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (m, name) => (Object.hasOwn(vars, name) ? vars[name] : m));
}

function findExisting(items, key) {
  const exact = items.find((it) => it.text.includes(key));
  if (exact) return exact;
  // 标签被项目改过的条目（例如「apply纪律（调整版）：…」）按键里冒号前的标签再认一次，
  // 这样它会被当成「被项目改过的同名条目」保留下来，而不是在旁边再追加一条
  const sep = key.indexOf('：');
  if (sep <= 0) return null;
  const label = key.slice(0, sep);
  return items.find((it) => it.text.replace(/^[\s*]+/, '').startsWith(label)) ?? null;
}

// 1.x → 2.x 规则改名。只更新有旧指纹且内容未改的条目，未托管或自定义条目保留。
function matchItem(items, item, managed) {
  const current = findExisting(items, item.key);
  const previous = !current && item.previousKey && findExisting(items, item.previousKey);
  const key = previous ? item.previousKey : item.key;
  const ex = current || previous;
  return { ex, action: classify(ex, item, managed?.[key]), previous: Boolean(previous) };
}

/**
 * 计划条目与项目里已有条目的关系：
 *   add            项目里没有，追加
 *   keep           已有且内容一致，不动
 *   update         是本技能上次写入的、项目没改过，而内容有更新，替换
 *   conflict       是本技能写入的，但项目后来改过，保留项目版本并提示
 *   keep-unmanaged 已有同名条目但不是本技能记录的，不替项目做决定
 */
function classify(existing, item, recorded) {
  if (!existing) return 'add';
  if (existing.text === item.text) return 'keep';
  if (recorded) return sha16(existing.text) === recorded ? 'update' : 'conflict';
  return 'keep-unmanaged';
}

// ---------------------------------------------------------------- 资产

function loadJson(rel, assetsDir) {
  try {
    return JSON.parse(readText(path.join(assetsDir, rel)));
  } catch (e) {
    throw new CliError(`读取资产 ${rel} 失败：${e.message}`);
  }
}

export function loadAssets(assetsDir) {
  if (!fs.existsSync(assetsDir)) throw new CliError(`找不到资产目录：${assetsDir}`);
  const assets = {
    dir: assetsDir,
    base: { context: loadJson('base/context.json', assetsDir), rules: loadJson('base/rules.json', assetsDir) },
    stacks: [],
    modules: [],
    templates: [],
    templatesDir: path.join(assetsDir, 'templates'),
    templateVars: {},
  };
  if (!Array.isArray(assets.base.context)) throw new CliError('base/context.json 应是数组');
  for (const art of Object.keys(assets.base.rules)) {
    if (!RULE_ARTIFACTS.includes(art)) throw new CliError(`base/rules.json 里有不认识的 artifact：${art}`);
  }
  for (const item of [...assets.base.context, ...RULE_ARTIFACTS.flatMap((a) => assets.base.rules[a] ?? [])]) {
    if (typeof item.key !== 'string' || !item.key || typeof item.text !== 'string') {
      throw new CliError('base 资产里每一条都要有非空的 key 和 text');
    }
  }
  const byDir = (sub, kind) => {
    const dir = path.join(assetsDir, sub);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
      const data = loadJson(path.join(sub, f), assetsDir);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new CliError(`${sub}/${f} 应是一个 JSON 对象`);
      if (path.basename(f, '.json') !== data.id) throw new CliError(`${sub}/${f} 的文件名与 id（${data.id}）不一致`);
      return { ...data, _kind: kind };
    });
  };
  assets.stacks = byDir('stacks', 'stack');
  assets.modules = byDir('modules', 'module');
  if (assets.stacks.some((s) => s.id === 'generic')) throw new CliError('generic 是保留的栈 id，不要建同名栈包');
  for (const s of [...assets.stacks, ...assets.modules]) {
    for (const item of [...(s.context ?? []), ...RULE_ARTIFACTS.flatMap((a) => s.rules?.[a] ?? [])]) {
      if (typeof item.key !== 'string' || !item.key || typeof item.text !== 'string') {
        throw new CliError(`${s.id} 里每一条都要有非空的 key 和 text`);
      }
    }
  }
  for (const s of [...assets.stacks, GENERIC_STACK]) {
    const optionIds = new Set();
    for (const sig of s.detect ?? []) {
      if (!sig.contains) continue;
      if (!Array.isArray(sig.files) || sig.files.length === 0) {
        throw new CliError(`技术栈 ${s.id} 的内容匹配信号要列出要检查的文件`);
      }
      try {
        new RegExp(sig.contains);
      } catch {
        throw new CliError(`技术栈 ${s.id} 的探测信号 contains 不是合法正则：${sig.contains}`);
      }
    }
    for (const opt of s.options ?? []) {
      if (optionIds.has(opt.id)) throw new CliError(`技术栈 ${s.id} 的选项 ${opt.id} 重复`);
      if (RESERVED_OPTION_IDS.has(opt.id)) throw new CliError(`技术栈 ${s.id} 的选项 id ${opt.id} 与内置条件键重名`);
      optionIds.add(opt.id);
    }
  }
  if (fs.existsSync(assets.templatesDir)) {
    assets.templates = fs.readdirSync(assets.templatesDir).filter((f) => f.endsWith('.md')).sort();
  }
  if (fs.existsSync(path.join(assets.templatesDir, 'vars.json'))) {
    assets.templateVars = loadJson('templates/vars.json', assetsDir);
  }
  return assets;
}

// ---------------------------------------------------------------- 探测

function existsRel(project, rel, kind) {
  try {
    const st = fs.statSync(path.join(project, ...rel.split('/')));
    return kind === 'dir' ? st.isDirectory() : st.isFile();
  } catch {
    return false;
  }
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 找出项目里匹配 `pattern` 的条目，返回相对路径。路径段里可以带 `*`：在文件名前面加一段星号，
 * 就在一层子目录里找（多模块工程、前后端同仓）；不带 `*` 时就是一次存在性检查。
 */
export function findRel(project, pattern, kind) {
  const segs = pattern.split('/');
  if (!segs.some((s) => s.includes('*'))) return existsRel(project, pattern, kind) ? [pattern] : [];
  const hits = [];
  const walk = (dir, i, rel) => {
    const seg = segs[i];
    const last = i === segs.length - 1;
    let entries;
    if (seg.includes('*')) {
      const re = new RegExp(`^${seg.split('*').map(escapeRe).join('.*')}$`);
      let list;
      try {
        list = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries = list
        .filter((e) => re.test(e.name) && (last || (e.isDirectory() && !e.name.startsWith('.') && !SCAN_IGNORE.has(e.name))))
        .map((e) => ({ name: e.name, path: path.join(dir, e.name), isDir: e.isDirectory() }));
    } else {
      const p = path.join(dir, seg);
      let st;
      try {
        st = fs.statSync(p);
      } catch {
        return;
      }
      if (!last && !st.isDirectory()) return;
      entries = [{ name: seg, path: p, isDir: st.isDirectory() }];
    }
    for (const e of entries) {
      const next = [...rel, e.name];
      if (last) {
        if (kind === 'dir' ? e.isDir : !e.isDir) hits.push(next.join('/'));
      } else {
        walk(e.path, i + 1, next);
      }
    }
  };
  walk(project, 0, []);
  return hits.sort();
}

/** 在项目里找第一个指定扩展名的文件（限制深度，跳过依赖和产物目录）。 */
export function findWithExts(root, exts, maxDepth = 4) {
  const wanted = new Set(exts.map((e) => e.toLowerCase()));
  let level = [root];
  for (let depth = 0; depth < maxDepth && level.length > 0; depth += 1) {
    const next = [];
    for (const dir of level) {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (ent.isFile()) {
          if (wanted.has(path.extname(ent.name).toLowerCase())) return path.relative(root, path.join(dir, ent.name));
        } else if (ent.isDirectory() && !ent.name.startsWith('.') && !SCAN_IGNORE.has(ent.name)) {
          next.push(path.join(dir, ent.name));
        }
      }
    }
    level = next;
  }
  return null;
}

function applySets(c, sets) {
  for (const [k, v] of Object.entries(sets ?? {})) {
    if (Object.hasOwn(c.sets, k) && c.sets[k] !== v) c.conflicts.push(k);
    else c.sets[k] = v;
  }
}

/** 读取待做内容匹配的文件；读不到或过大（多半是产物）时返回 null。 */
function readIfSmall(file) {
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) return null;
    return readText(file);
  } catch {
    return null;
  }
}

/**
 * 探测信号有两种：
 *   - 存在性：files / dirs（路径段可带 *）、exts（递归找扩展名）。带 strong 的是这个栈特有的信号，
 *     没命中任何 strong 信号的栈即使分数够也不给 high（package.json、.ts 这类信号谁都会有）。
 *   - 内容匹配：contains（正则）在 files 里找。命中写入 sets，有文件但都没命中写入 otherwise；
 *     一个文件都没有就什么都不写，这个选项留给用户。
 */
export function detect(project, assets) {
  const candidates = assets.stacks.map((s) => {
    const signals = s.detect ?? [];
    // 栈包未标注 strong 时，命中任一信号即视为强信号
    const strongByDefault = !signals.some((x) => x.strong);
    const c = { id: s.id, label: s.label, maturity: s.maturity, score: 0, strong: false, evidence: [], sets: {}, conflicts: [] };
    for (const sig of signals) {
      if (sig.contains) {
        const files = sig.files.flatMap((p) => findRel(project, p, 'file'));
        if (files.length === 0) continue;
        const re = new RegExp(sig.contains, 'm');
        let matched = null;
        for (const f of files) {
          const m = re.exec(readIfSmall(path.join(project, ...f.split('/'))) ?? '');
          if (m) {
            matched = { file: f, text: m[0] };
            break;
          }
        }
        if (matched) {
          if (sig.weight) c.score += sig.weight;
          if (sig.strong || strongByDefault) c.strong = true;
          c.evidence.push(`${matched.file} =~ ${matched.text}`);
          applySets(c, sig.sets);
        } else {
          const where = files.length === 1 ? files[0] : `${files[0]} 等 ${files.length} 个文件`;
          c.evidence.push(`${where} !~ ${sig.contains}`);
          applySets(c, sig.otherwise);
        }
        continue;
      }
      let hit = null;
      if (sig.files || sig.dirs) {
        const kind = sig.files ? 'file' : 'dir';
        hit = (sig.files ?? sig.dirs).map((p) => findRel(project, p, kind)[0]).find(Boolean) ?? null;
      } else if (sig.exts) {
        hit = findWithExts(project, sig.exts);
      }
      if (!hit) continue;
      c.score += sig.weight;
      if (sig.strong || strongByDefault) c.strong = true;
      c.evidence.push(hit);
      applySets(c, sig.sets);
    }
    return c;
  });
  candidates.sort((a, b) => b.score - a.score);
  const [top] = candidates;
  let confidence = 'none';
  if (top && top.score > 0) {
    const rivals = candidates.filter((c) => c !== top && c.score > 0);
    // 分数接近，或者另有一个栈也拿到了足够的证据（比如前后端同仓）：不替用户选
    if (rivals.length > 0 && (top.score - rivals[0].score < 2 || rivals.some((c) => c.score >= 3))) confidence = 'ambiguous';
    else if (top.score >= 3 && top.strong) confidence = 'high';
    else confidence = 'low';
  }
  return { stack: confidence === 'none' ? null : top.id, confidence, candidates };
}

function pickOptions(stackDef, cand, cliSet, prior) {
  const options = {};
  const unresolved = [];
  const known = stackDef.options ?? [];
  for (const [k, v] of Object.entries(cliSet)) {
    if (!known.some((o) => o.id === k)) {
      throw new CliError(`技术栈 ${stackDef.id} 没有选项 ${k}${known.length ? `，可选：${known.map((o) => o.id).join(' / ')}` : ''}`);
    }
    const opt = known.find((o) => o.id === k);
    if (opt.choices && !opt.choices.includes(v)) throw new CliError(`选项 ${k} 不接受 ${v}，可选：${opt.choices.join(' / ')}`);
  }
  for (const opt of known) {
    const conflicting = cand?.conflicts.includes(opt.id);
    let value = null;
    let source = null;
    if (Object.hasOwn(cliSet, opt.id)) [value, source] = [cliSet[opt.id], 'flag'];
    else if (!conflicting && cand?.sets[opt.id] !== undefined) [value, source] = [cand.sets[opt.id], 'detect'];
    else if (!conflicting && prior?.[opt.id] !== undefined && prior?.[opt.id] !== null) [value, source] = [prior[opt.id], 'answers'];
    else if (opt.default !== undefined && opt.default !== null) [value, source] = [opt.default, 'default'];
    if (value === null) unresolved.push(opt);
    options[opt.id] = value === null ? null : { value, source };
  }
  return { options, unresolved };
}

/** 选项取值压平成 { id: 取值 }；已经是压平形态的（bootstrap.json 里记录的）原样返回。 */
function flatOptions(options) {
  return Object.fromEntries(Object.entries(options ?? {}).map(([k, v]) => [k, v && typeof v === 'object' ? v.value : v]));
}

/** 验收方式：栈包用 verify_mode 选项让用户选时以选项为准，否则用栈包写死的值，都没有按 tests。 */
function verifyModeOf(stackDef, flat) {
  if (stackDef.options?.some((o) => o.id === 'verify_mode') && flat.verify_mode) return flat.verify_mode;
  return stackDef.verify_mode ?? 'tests';
}

function listStacks(assets) {
  return [...assets.stacks, GENERIC_STACK].map((s) => ({ id: s.id, label: s.label, maturity: s.maturity }));
}

function moduleAppliesTo(mod, stackId) {
  const stacks = (mod.context ?? []).map((it) => it.when?.stack);
  const all = stacks.flat().filter(Boolean);
  return all.length === 0 || all.includes(stackId);
}

function listModules(assets, stackId) {
  return assets.modules.map((m) => ({
    id: m.id,
    label: m.label,
    description: m.description ?? '',
    appliesToStack: moduleAppliesTo(m, stackId),
  }));
}

function readState(project) {
  const openspecDir = path.join(project, 'openspec');
  const configFile = path.join(project, ...CONFIG_REL.split('/'));
  const answersFile = path.join(project, ...ANSWERS_REL.split('/'));
  const state = { project, openspecDir, configFile, answersFile, openspecDirExists: false, config: null, answers: null, detectedLanguage: null };
  try {
    state.openspecDirExists = fs.statSync(openspecDir).isDirectory();
  } catch {
    state.openspecDirExists = false;
  }
  if (fs.existsSync(configFile)) state.config = parseConfig(readText(configFile));
  if (!state.openspecDirExists) state.configState = 'none';
  else if (!state.config) state.configState = 'missing';
  else {
    const d = classifyDefault(state.config);
    state.configState = d.isDefault ? 'default' : 'custom';
    state.detectedLanguage = d.language;
  }
  if (fs.existsSync(answersFile)) {
    try {
      state.answers = JSON.parse(readText(answersFile));
    } catch (e) {
      throw new CliError(`${ANSWERS_REL} 不是合法 JSON：${e.message}`);
    }
  }
  return state;
}

/** init 默认生成的 config.yaml：只有 schema，外加可选的几行语言声明。 */
export function classifyDefault(cfg) {
  const extra = cfg.topKeys.filter((k) => k.key !== 'schema' && k.key !== 'context');
  if (extra.length > 0 || cfg.problems.length > 0 || cfg.context?.unmanageable) return { isDefault: false };
  if (!cfg.context) return { isDefault: true, language: null };
  const langLine = /^Language:\s*(.+)$/;
  const isLangLine = (t) => langLine.test(t) || /^All artifacts must be written in .+\.$/.test(t)
    || /^Keep OpenSpec structural headings and SHALL\/MUST keywords in English\.$/.test(t);
  const texts = cfg.context.items.map((i) => i.text).filter(Boolean);
  if (!texts.every(isLangLine)) return { isDefault: false };
  const lang = texts.map((t) => langLine.exec(t)).find(Boolean);
  return { isDefault: true, language: lang ? lang[1].trim() : null };
}

function stateSummary(state) {
  return {
    openspecDir: state.openspecDirExists,
    config: state.configState,
    answers: state.answers?.selection ?? null,
  };
}

function selectionFromAnswers(state, assets) {
  const prev = state.answers?.selection;
  if (!prev?.stack) throw new CliError(`${ANSWERS_REL} 里没有记录技术栈，无法确认当初装了什么；重跑 plan / apply 即可重建`);
  const stackDef = prev.stack === 'generic' ? GENERIC_STACK : assets.stacks.find((s) => s.id === prev.stack);
  if (!stackDef) throw new CliError(`${ANSWERS_REL} 记录的技术栈 ${prev.stack} 没有对应的栈包（技能资产可能缺文件）`);
  return {
    project: state.project,
    stack: prev.stack,
    stackDef,
    stackSource: 'answers',
    profile: prev.profile,
    modules: prev.modules ?? [],
    moduleDefs: (prev.modules ?? []).map((id) => assets.modules.find((m) => m.id === id)).filter(Boolean),
    language: prev.language ?? '简体中文',
    options: prev.options ?? {},
    verify_mode: verifyModeOf(stackDef, flatOptions(prev.options)),
  };
}

function resolveSelection(cli, state, assets) {
  const det = detect(state.project, assets);
  const prev = state.answers?.selection ?? null;
  const warnings = [];
  let stackId;
  let stackSource;
  if (cli.stack) [stackId, stackSource] = [cli.stack, 'flag'];
  else if (prev?.stack) [stackId, stackSource] = [prev.stack, 'answers'];
  else if (det.confidence === 'high') [stackId, stackSource] = [det.stack, 'detect'];
  else {
    const near = det.stack ? `，最接近的是 ${det.stack}（得分见 candidates）` : '';
    throw new CliError(`无法确定技术栈：探测结果为 ${det.confidence}${near}。询问用户后用 --stack 指定；可选：${listStacks(assets).map((s) => s.id).join(' / ')}`, 1, { candidates: det.candidates });
  }
  const stackDef = stackId === 'generic' ? GENERIC_STACK : assets.stacks.find((s) => s.id === stackId);
  if (!stackDef) throw new CliError(`未知技术栈 ${stackId}；可选：${listStacks(assets).map((s) => s.id).join(' / ')}`);
  if (stackSource === 'answers' && det.confidence === 'high' && det.stack !== stackId) {
    warnings.push(`探测到的技术栈是 ${det.stack}，与上次记录的 ${stackId} 不一致；已沿用记录值，要改用请加 --stack ${det.stack}`);
  }
  if (prev?.stack && prev.stack !== stackId) {
    warnings.push(`技术栈从 ${prev.stack} 改为 ${stackId}：本技能不删除已写入的条目，两套条款会同时留在配置里；要干净切换请加 --replace`);
  }
  const { options, unresolved } = pickOptions(stackDef, det.candidates.find((c) => c.id === stackId), cli.set, prev?.options);
  const required = unresolved.filter((o) => o.required);
  if (required.length > 0) {
    throw new CliError(`缺少必填选项：${required.map((o) => `${o.id}（${o.question} 可选：${o.choices.join(' / ')}）`).join('；')}。询问用户后用 --set ${required[0].id}=<值> 指定`);
  }
  let profile = cli.profile ?? prev?.profile ?? (state.configState === 'custom' ? 'standard' : 'full');
  if (!PROFILES.includes(profile)) throw new CliError(`--profile 只接受 ${PROFILES.join(' / ')}，收到 ${profile}`);
  let modules = cli.modules !== undefined
    ? (cli.modules.trim().toLowerCase() === 'none' ? [] : cli.modules.split(',').map((s) => s.trim()).filter(Boolean))
    : (prev?.modules ?? []).slice();
  const unknown = modules.filter((m) => !assets.modules.some((x) => x.id === m));
  if (unknown.length > 0) {
    throw new CliError(`未知模块 ${unknown.join(', ')}；可选：${assets.modules.map((m) => m.id).join(' / ') || '（没有可用模块）'}`);
  }
  modules = [...new Set(modules)];
  const moduleDefs = modules.map((id) => assets.modules.find((m) => m.id === id));
  for (const m of moduleDefs) {
    if (!moduleAppliesTo(m, stackId)) warnings.push(`模块 ${m.id} 对技术栈 ${stackId} 没有内容，本次不会写入任何条目`);
  }
  return {
    project: state.project,
    stack: stackId,
    stackDef,
    stackSource,
    profile,
    modules,
    moduleDefs,
    language: cli.language ?? prev?.language ?? state.detectedLanguage ?? '简体中文',
    options,
    unresolved,
    verify_mode: verifyModeOf(stackDef, flatOptions(options)),
    detection: det,
    warnings,
  };
}

// ---------------------------------------------------------------- 组合

function matchesWhen(when, ctx) {
  if (!when) return true;
  return Object.entries(when).every(([k, v]) => (Array.isArray(v) ? v.includes(ctx[k]) : ctx[k] === v));
}

function upsert(list, item) {
  const i = list.findIndex((x) => x.key === item.key);
  if (i >= 0) list[i] = item;
  else list.push(item);
}

/** 基础集 → 栈包（同 key 覆盖）→ 选装模块，得到这个项目最终要生效的条目。 */
export function compose(sel, assets) {
  const flat = flatOptions(sel.options);
  const ctx = {
    stack: sel.stack,
    verify_mode: sel.verify_mode,
    profile: sel.profile,
    options: sel.options,
    modules: sel.modules,
    language: sel.language,
    // 栈选项的取值可以直接当 when 的键用，例如 when: { persistence: "jpa" }
    ...Object.fromEntries(Object.entries(flat).filter(([k]) => !RESERVED_OPTION_IDS.has(k) && k !== 'verify_mode')),
  };
  const active = (raw) => (!raw.profile || raw.profile === sel.profile) && matchesWhen(raw.when, ctx);
  const make = (raw, source) => ({ key: raw.key, ...(raw.previousKey ? { previousKey: raw.previousKey } : {}), text: renderVars(raw.text, { language: sel.language }), source });
  const layers = [['base', assets.base], [`stack:${sel.stack}`, sel.stackDef], ...sel.moduleDefs.map((m) => [`module:${m.id}`, m])];
  const context = [];
  const rules = Object.fromEntries(RULE_ARTIFACTS.map((a) => [a, []]));
  for (const [source, layer] of layers) {
    for (const raw of layer?.context ?? []) if (active(raw)) upsert(context, make(raw, source));
    for (const art of RULE_ARTIFACTS) {
      for (const raw of layer?.rules?.[art] ?? []) if (active(raw)) upsert(rules[art], make(raw, source));
    }
  }
  return { context, rules };
}

function counts(comp) {
  return { context: comp.context.length, ...Object.fromEntries(RULE_ARTIFACTS.filter((a) => comp.rules[a].length).map((a) => [a, comp.rules[a].length])) };
}

// ---------------------------------------------------------------- 解析 config.yaml

/**
 * 只认 OpenSpec 的规范布局：顶层 `key:`，`context: |` 字面块，`rules:` 下每个 artifact 一组 `- ` 列表。
 * 认不出的行记进 problems，由调用方决定是否放弃自动合并。不处理锚点、别名、流式写法和嵌套结构。
 */
export function parseConfig(text) {
  const raw = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = raw.split(/\r?\n/);
  const n = lines.length;
  const cfg = { eol: raw.includes('\r\n') ? '\r\n' : '\n', lines, schema: null, schemaLine: -1, context: null, rules: null, problems: [], topKeys: [] };
  let i = 0;
  while (i < n) {
    const line = lines[i];
    const t = line.trim();
    if (t === '' || t.startsWith('#') || leadingSpaces(line) > 0) {
      i += 1;
      continue;
    }
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(t);
    if (!m) {
      cfg.problems.push({ scope: 'top', line: i + 1, message: '无法识别的顶层行（多文档分隔符、带引号的键等），脚本不处理' });
      i += 1;
      continue;
    }
    const key = m[1];
    const value = m[2].trim();
    if (MANAGED_TOP_KEYS.has(key) && cfg.topKeys.some(t=>t.key===key))
      cfg.problems.push({scope:'top',line:i+1,message:'重复的顶层配置键 '+key});
    cfg.topKeys.push({ key, line: i });
    if (key === 'schema') {
      cfg.schema = unquote(value);
      cfg.schemaLine = i;
      i += 1;
    } else if (key === 'context') {
      i = parseContext(cfg, i, value);
    } else if (key === 'rules') {
      i = parseRules(cfg, i);
    } else {
      i += 1;
    }
  }
  return cfg;
}

function parseContext(cfg, i, value) {
  const { lines } = cfg;
  const n = lines.length;
  if (/^[&*!]/.test(value)) {
    cfg.problems.push({ scope: 'context', line: i + 1, message: 'context 使用了锚点、别名或标签，脚本不处理' });
    cfg.context = { keyLine: i, unmanageable: true, items: [] };
    return i + 1;
  }
  if (value !== '' && !/^[|>][0-9+-]*$/.test(value)) {
    cfg.context = { keyLine: i, inline: true, items: [{ line: i, indent: 0, text: unquote(value) }] };
    return i + 1;
  }
  const content = [];
  let j = i + 1;
  while (j < n) {
    if (lines[j].trim() === '') {
      j += 1;
      continue;
    }
    if (leadingSpaces(lines[j]) === 0) break;
    content.push(j);
    j += 1;
  }
  const endLine = content.length > 0 ? content[content.length - 1] + 1 : i + 1;
  const indicator = /^[|>](\d+)/.exec(value); // 块头里显式写了缩进，例如 |4
  cfg.context = {
    keyLine: i,
    style: value === '' ? '|' : value,
    contentLines: content,
    endLine,
    indent: content.length > 0 ? Math.min(...content.map((k) => leadingSpaces(lines[k]))) : indicator ? Number(indicator[1]) : 2,
    items: content.map((k) => ({ line: k, indent: leadingSpaces(lines[k]), text: lines[k].trim() })),
  };
  return endLine;
}

function parseRules(cfg, i) {
  const { lines } = cfg;
  const n = lines.length;
  const rules = { keyLine: i, indent: null, order: [], artifacts: {}, endLine: n, lastLine: i };
  let current = null;
  let j = i + 1;
  while (j < n) {
    const line = lines[j];
    const t = line.trim();
    const ind = leadingSpaces(line);
    if (t === '' || t.startsWith('#')) {
      j += 1;
      continue;
    }
    if (ind === 0) break;
    if (t === '-' || t.startsWith('- ')) {
      if (!current) {
        cfg.problems.push({ scope: 'rules', line: j + 1, message: '列表项出现在任何 artifact 键之前' });
        j += 1;
        continue;
      }
      const first = t === '-' ? '' : t.slice(1).trim();
      const cont = [];
      let k = j + 1;
      while (k < n) {
        const tk = lines[k].trim();
        if (tk === '') {
          let m2 = k + 1;
          while (m2 < n && lines[m2].trim() === '') m2 += 1;
          if (m2 < n && leadingSpaces(lines[m2]) > ind) {
            k = m2;
            continue;
          }
          break;
        }
        if (leadingSpaces(lines[k]) <= ind) break;
        if (tk === '-' || tk.startsWith('- ')) {
          cfg.problems.push({ scope: `rules:${current.name}`, line: k + 1, message: '规则条目里有嵌套列表，脚本不处理' });
          current.unmanageable = true;
        }
        cont.push(tk);
        k += 1;
      }
      if (/^(&|\*|!|<<)/.test(first)) {
        cfg.problems.push({ scope: `rules:${current.name}`, line: j + 1, message: '规则条目使用了锚点、别名或标签，脚本不处理' });
        current.unmanageable = true;
      }
      current.items.push({ start: j, end: k - 1, indent: ind, text: unquote([first, ...cont].filter(Boolean).join(' ')) });
      rules.lastLine = k - 1;
      j = k;
      continue;
    }
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(t);
    const value = m ? m[2].trim() : '';
    if (m && (value === '' || value === '[]')) {
      if (rules.indent === null) rules.indent = ind;
      if (rules.artifacts[m[1]]) cfg.problems.push({ scope: `rules:${m[1]}`, line: j + 1, message: 'artifact 键重复' });
      current = { name: m[1], keyLine: j, indent: ind, emptyFlow: value === '[]', items: [] };
      rules.artifacts[m[1]] = current;
      rules.order.push(m[1]);
      rules.lastLine = j;
    } else {
      const name = m ? m[1] : null;
      const scope = name ? `rules:${name}` : current ? `rules:${current.name}` : 'rules';
      cfg.problems.push({
        scope,
        line: j + 1,
        message: name ? `「${name}」的规则不是逐条列表（流式写法或单行字符串），脚本不处理` : '无法识别的行（锚点合并 <<、多行字符串等），脚本不处理',
      });
      if (name && !rules.artifacts[name]) {
        rules.artifacts[name] = { name, keyLine: j, indent: ind, items: [], unmanageable: true };
        rules.order.push(name);
      }
      if (current?.name === name) current.unmanageable = true;
    }
    j += 1;
  }
  rules.endLine = j;
  cfg.rules = rules;
  return j;
}

// ---------------------------------------------------------------- 生成与合并

function renderContext(context) {
  return ['context: |', ...context.map((it) => `  ${it.text}`)];
}

function renderRules(rules) {
  const out = ['rules:'];
  for (const art of RULE_ARTIFACTS) {
    if (rules[art].length === 0) continue;
    out.push(`  ${art}:`, ...rules[art].map((it) => `    - ${yamlScalar(it.text)}`));
  }
  return out;
}

export function renderFresh({ schema, comp, header = [] }) {
  const lines = [...header, `schema: ${schema || 'spec-driven'}`];
  if (comp.context.length > 0) lines.push('', ...renderContext(comp.context));
  if (RULE_ARTIFACTS.some((a) => comp.rules[a].length > 0)) lines.push('', ...renderRules(comp.rules));
  return `${lines.join('\n')}\n`;
}

/** 不归本技能管的顶层段落（比如 operations:），整体替换时原样带走。 */
export function otherSectionLines(cfg) {
  const out = [];
  let current = null;
  for (const line of cfg.lines) {
    const t = line.trim();
    if (t !== '' && !t.startsWith('#') && leadingSpaces(line) === 0) {
      const m = /^[A-Za-z_][\w-]*:/.exec(t);
      current = m ? t.slice(0, m[0].length - 1) : null;
    }
    if (current && !MANAGED_TOP_KEYS.has(current)) out.push(line);
  }
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out;
}

// 用户选择只对同一位置、同一对文本生效。
const digest = text => crypto.createHash('sha256').update(text).digest('hex');

function ruleDecisions(cli, state) {
  const rules = cli.choices?.rules ?? [];
  if (!Array.isArray(rules)) throw new CliError('rules 必须是数组');
  if (rules.some(r=>!r || typeof r.id!=='string')) throw new CliError('规则决定缺少 id');
  const pending = new Map(rules.map(r => [r.id,r]));
  if (pending.size !== rules.length) throw new CliError('重复规则决定');
  const replacements = cli.replace ? {} : {...state.answers?.replacements};
  const conflicts = [], resolved = [], saved = cli.replace ? {} : {...state.answers?.decisions};
  function decide(scope, items, item, managed) {
    const hit = matchItem(items,item,managed);
    const id = scope+'/'+item.key;
    const candidates = items.filter(it => findExisting([it],item.key) ||
      (item.previousKey && findExisting([it],item.previousKey)));
    if (candidates.length>1) {
      conflicts.push({id,reason:'ambiguous',manual:true});
      return {...hit,action:'blocked'};
    }
    if (cli.projectRules && hit.action==='update') hit.action='review-update';
    if (cli.projectRules && hit.action==='add' && (managed?.[item.key] || managed?.[item.previousKey] || saved[id]))
      hit.action='review-restore';
    if (!['conflict','keep-unmanaged','review-update','review-restore'].includes(hit.action)) {
      delete saved[id];
      return hit;
    }
    const current = hit.ex?.text ?? '', proposed = item.text;
    const currentHash = digest(current), proposedHash = digest(proposed);
    const previousKey = hit.previous ? item.previousKey : undefined;
    const choice = pending.get(id) ?? saved[id];
    if (!choice || choice.currentHash!==currentHash || choice.proposedHash!==proposedHash) {
      delete saved[id];
      conflicts.push({id,current,proposed,currentHash,proposedHash,previousKey,reason:hit.action});
      return hit;
    }
    if (pending.has(id)) {
      const action = choice.choice;
      if(action==='replace') replacements[id]=true;
      else delete replacements[id];
      if (!['keep','merge','replace'].includes(action)) throw new CliError('无效规则选择 '+id);
      pending.delete(id);
      delete saved[id];
      if (action==='merge') {
        const text = choice.text;
        if (typeof text!=='string' || !text.includes(item.key) || text!==text.trim()
            || /[\x00-\x1f\u0085\u2028\u2029]/.test(text) || text===proposed)
          throw new CliError('合并内容须为包含新键的单行自定义文本 '+id);
        saved[id]={choice:action,currentHash:digest(text),proposedHash};
      }
      if (action==='keep') saved[id]={choice:action,currentHash,proposedHash};
      if (action!=='keep') {
        const text=action==='merge'?choice.text:proposed;
        resolved.push({id,scope,item,text,previousKey,action});
        return {...hit,action:hit.ex?'update':'add',text};
      }
    }
    return {...hit,action:'retained'};
  }
  function validate(config) {
    if (pending.size) throw new CliError('未知或过期的规则决定，请重新 plan '+[...pending.keys()].join(','));
    if (!resolved.length) return;
    if (config.mode!=='merge') throw new CliError('请手动处理配置布局');
    const parsed = parseConfig(config.content);
    for(const r of resolved) {
      const items = r.scope==='context'?parsed.context?.items:parsed.rules?.artifacts[r.scope.slice(6)]?.items;
      if (!items || items.filter(it=>findExisting([it],r.item.key)).length!==1 ||
          findExisting(items,r.item.key)?.text!==r.text || (r.previousKey && findExisting(items,r.previousKey)))
        throw new CliError('无法安全回读规则 '+r.id);
    }
  }
  return {decide,validate,conflicts,saved,replacements};
}

/** 按键合并，无法安全写入的布局返回 blocked。 */
export function mergeConfig(cfg, comp, prevManaged, decide = (_, ...args)=>matchItem(...args)) {
  const ops = [];
  const touched = new Set();
  const changes = { context: [], rules: {} };
  const need = (scope) => touched.add(scope);

  const ctxItems = cfg.context && !cfg.context.unmanageable ? cfg.context.items : [];
  const ctxAdd = [];
  let inlineText;
  for (const item of comp.context) {
    const { ex, action, previous, text=item.text } = decide("context", ctxItems, item, prevManaged?.context);
    changes.context.push({ key: item.key, action, source: item.source, ...(previous ? { previousKey: item.previousKey } : {}) });
    if (action === 'add') ctxAdd.push(text);
    else if (action === 'update') {
      need('context');
      if(cfg.context.inline) inlineText=text;
      else ops.push({ pos: ex.line, kind: 'edit', count: 1, lines: [`${' '.repeat(ex.indent)}${text}`] });
    }
  }
  if (ctxAdd.length > 0 || inlineText) {
    need('context');
    if (!cfg.context) {
      if (cfg.schemaLine >= 0) {
        ops.push({ pos: cfg.schemaLine + 1, kind: 'insert', lines: ['', ...renderContext(ctxAdd.map((text) => ({ text })))] });
      } else {
        ops.push({ pos: endPos(cfg), kind: 'insert', lines: ['', ...renderContext(ctxAdd.map((text) => ({ text })))] });
      }
    } else if (cfg.context.inline) {
      ops.push({ pos: cfg.context.keyLine, kind: 'edit', count: 1, lines: ['context: |'] });
      const kept = cfg.context.items.map((it) => inlineText ?? it.text).filter(Boolean).map((t) => `  ${t}`);
      ops.push({ pos: cfg.context.keyLine + 1, kind: 'insert', lines: [...kept, ...ctxAdd.map((t) => `  ${t}`)] });
    } else {
      const indent = ' '.repeat(cfg.context.indent);
      // 折叠块（>）里相邻的行会被并成一段，所以追加的每一行前面都要空一行，才各自成段
      const folded = cfg.context.style.startsWith('>');
      const added = [];
      ctxAdd.forEach((t, i) => {
        if (folded && (i > 0 || cfg.context.items.length > 0)) added.push('');
        added.push(`${indent}${t}`);
      });
      ops.push({ pos: cfg.context.endLine, kind: 'insert', lines: added });
    }
  }

  const pendingRules = {};
  // 缺失的 artifact 统一放在最后一个已有 artifact 之后（含它本次追加的条目），所以循环结束后再入队
  const missingBlocks = [];
  for (const art of RULE_ARTIFACTS) {
    const items = comp.rules[art];
    if (items.length === 0) continue;
    changes.rules[art] = [];
    const existing = cfg.rules?.artifacts[art] ?? null;
    if (existing?.unmanageable) {
      // 这个 artifact 看不懂，我们的条目加不进去：算作需要改动，让它记录的 problem 阻塞本次合并
      need(`rules:${art}`);
      for (const item of items) changes.rules[art].push({ key: item.key, action: 'blocked', source: item.source });
      continue;
    }
    const add = [];
    for (const item of items) {
      const { ex, action, previous, text=item.text } = decide("rules/"+art, existing?.items ?? [], item, prevManaged?.rules?.[art]);
      changes.rules[art].push({ key: item.key, action, source: item.source, ...(previous ? { previousKey: item.previousKey } : {}) });
      if (action === 'add') add.push(text);
      else if (action === 'update') {
        need(`rules:${art}`);
        ops.push({ pos: ex.start, kind: 'edit', count: ex.end - ex.start + 1, lines: [`${' '.repeat(ex.indent)}- ${yamlScalar(text)}`] });
      }
    }
    if (add.length === 0) continue;
    need(`rules:${art}`);
    const asItems = (indent) => add.map((t) => `${' '.repeat(indent)}- ${yamlScalar(t)}`);
    if (!cfg.rules) {
      pendingRules[art] = add;
    } else if (!existing) {
      const artIndent = cfg.rules.indent ?? 2;
      missingBlocks.push([`${' '.repeat(artIndent)}${art}:`, ...asItems(artIndent + 2)]);
    } else {
      const itemIndent = existing.items.length > 0 ? existing.items[existing.items.length - 1].indent : existing.indent + 2;
      if (existing.emptyFlow) {
        ops.push({ pos: existing.keyLine, kind: 'edit', count: 1, lines: [`${' '.repeat(existing.indent)}${existing.name}:`] });
      }
      const at = existing.items.length > 0 ? existing.items[existing.items.length - 1].end + 1 : existing.keyLine + 1;
      ops.push({ pos: at, kind: 'insert', lines: asItems(itemIndent) });
    }
  }

  if (missingBlocks.length > 0) {
    ops.push({ pos: cfg.rules.lastLine + 1, kind: 'insert', lines: missingBlocks.flat() });
  }
  // 配置里原本没有 rules 键：所有 artifact 写进同一个 rules 块
  if (Object.keys(pendingRules).length > 0) {
    const block = ['', 'rules:'];
    for (const art of RULE_ARTIFACTS) {
      if (!pendingRules[art]) continue;
      block.push(`  ${art}:`, ...pendingRules[art].map((t) => `    - ${yamlScalar(t)}`));
    }
    ops.push({ pos: endPos(cfg), kind: 'insert', lines: block });
  }

  const relevant = cfg.problems.filter((p) => p.scope === 'top' || touched.has(p.scope));
  if (relevant.length > 0) return { blocked: true, problems: relevant, changes };

  const out = cfg.lines.slice();
  // 从后往前套用，前面的行号才不会错位；同一位置先改行再插入
  const ordered = ops.map((op, seq) => ({ ...op, seq }))
    .sort((a, b) => b.pos - a.pos || (a.kind === 'edit' ? -1 : 1) - (b.kind === 'edit' ? -1 : 1) || b.seq - a.seq);
  for (const op of ordered) {
    if (op.kind === 'edit') out.splice(op.pos, op.count, ...op.lines);
    else out.splice(op.pos, 0, ...op.lines);
  }
  return { blocked: false, text: out.join(cfg.eol) + (out.length > 0 && out[out.length - 1] === '' ? '' : cfg.eol), changes };
}

function endPos(cfg) {
  const { lines } = cfg;
  return lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

// ---------------------------------------------------------------- diff

export function unifiedDiff(a, b, from = `a/${CONFIG_REL}`, to = `b/${CONFIG_REL}`, context = 3) {
  if (a.length === b.length && a.every((s, i) => s === b[i])) return [];
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ t: ' ', s: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ t: '-', s: a[i] });
      i += 1;
    } else {
      ops.push({ t: '+', s: b[j] });
      j += 1;
    }
  }
  while (i < n) ops.push({ t: '-', s: a[i++] });
  while (j < m) ops.push({ t: '+', s: b[j++] });

  const fmt = (start, count) => (count === 1 ? `${start}` : count === 0 ? `${start - 1},0` : `${start},${count}`);
  const out = [`--- ${from}`, `+++ ${to}`];
  let idx = 0;
  while (idx < ops.length) {
    while (idx < ops.length && ops[idx].t === ' ') idx += 1;
    if (idx >= ops.length) break;
    const start = Math.max(0, idx - context);
    let end = idx;
    let lastChange = idx;
    while (end < ops.length) {
      if (ops[end].t !== ' ') lastChange = end;
      if (end - lastChange > context) break;
      end += 1;
    }
    const stop = Math.min(ops.length, lastChange + 1 + context);
    const hunk = ops.slice(start, stop);
    const aStart = ops.slice(0, start).filter((o) => o.t !== '+').length + 1;
    const bStart = ops.slice(0, start).filter((o) => o.t !== '-').length + 1;
    out.push(`@@ -${fmt(aStart, hunk.filter((o) => o.t !== '+').length)} +${fmt(bStart, hunk.filter((o) => o.t !== '-').length)} @@`);
    for (const o of hunk) out.push(`${o.t}${o.s}`);
    idx = stop;
  }
  return out;
}

// ---------------------------------------------------------------- 模板

function planTemplates(state, assets, sel, replace) {
  const vars = { ...assets.templateVars, ...(sel.stackDef.template_vars ?? {}) };
  const prev = state.answers?.templates ?? {};
  return assets.templates.map((name) => {
    const content = renderVars(readText(path.join(assets.templatesDir, name)), vars);
    const leftover = [...new Set([...content.matchAll(/\{\{(\w+)\}\}/g)].map((mm) => mm[1]))];
    if (leftover.length > 0) throw new CliError(`模板 ${name} 有未定义的占位符：${leftover.join(', ')}（在栈包的 template_vars 或 templates/vars.json 里补上）`);
    const target = path.join(state.project, ...TEMPLATES_REL.split('/'), name);
    let action = 'write';
    let reason = '';
    if (fs.existsSync(target)) {
      const current = readText(target);
      if (current === content) [action, reason] = ['skip', 'already-current'];
      else if (prev[name] && prev[name] === sha16(current)) [action, reason] = ['update', 'installed-by-this-skill'];
      else if (replace) [action, reason] = ['update', 'replace-flag'];
      else [action, reason] = ['conflict', 'modified-by-project'];
    }
    return { file: `${TEMPLATES_REL}/${name}`, action, reason, content };
  });
}

// ---------------------------------------------------------------- 计划 / 执行 / 校验

function headerFor(sel) {
  const modules = sel.modules.length > 0 ? `, modules=${sel.modules.join('+')}` : '';
  return [
    `# 由 openspec-bootstrap v${VERSION} 生成：stack=${sel.stack}, profile=${sel.profile}${modules}。`,
    `# 可以直接追加自己的条目。重跑本技能会按键增量合并，不会覆盖被项目改动过的条目；本次选择记录在 ${ANSWERS_REL}。`,
  ];
}

function initCommand(project, tools) {
  return `openspec init "${project}" --tools ${tools} --no-copilot-cloud --no-animation`;
}

function computePlan(cli, assets) {
  const state = readState(cli.project);
  const sel = resolveSelection(cli, state, assets);
  const comp = compose(sel, assets);
  const schema = state.config?.schema ?? 'spec-driven';
  if (schema !== 'spec-driven') throw new CliError(`只支持 spec-driven，当前项目的 schema 是 ${schema}`);
  const dev=development(cli.project,cli.environment?.middleware,cli.choices?.devCompose,state.answers?.devCompose);
  const decisions = ruleDecisions(cli,state);
  const templates = planTemplates(state, assets, sel, cli.replace);
  const cfg = state.config;
  const eol = cfg?.eol ?? '\n';
  const fresh = () => {
    const body = renderFresh({ schema, comp, header: headerFor(sel) });
    const other = cfg && cfg.problems.length === 0 ? otherSectionLines(cfg) : [];
    return other.length > 0 ? `${body}\n${other.join(eol)}${eol}` : body;
  };
  const alreadyThere = (item, art) => (art ? cfg?.rules?.artifacts[art]?.items ?? [] : cfg?.context?.items ?? [])
    .some((x) => x.text.includes(item.key));
  const fullChanges = () => ({
    context: comp.context.map((it) => ({ key: it.key, action: cfg && alreadyThere(it) ? 'replace' : 'add', source: it.source })),
    rules: Object.fromEntries(RULE_ARTIFACTS.filter((a) => comp.rules[a].length > 0).map((a) => [a, comp.rules[a].map((it) => ({
      key: it.key,
      action: cfg && alreadyThere(it, a) ? 'replace' : 'add',
      source: it.source,
    }))])),
  });

  // write：项目还没有配置（或只是 init 默认配置）；replace：用户明确要求整体覆盖；merge：按键增量合并
  const overwriting = state.configState === 'custom' && cli.replace;
  let config;
  if (state.configState === 'none' || state.configState === 'missing' || state.configState === 'default' || overwriting) {
    const content = fresh();
    config = {
      mode: overwriting ? 'replace' : 'write',
      content,
      diff: unifiedDiff(cfg ? cfg.lines.slice(0, endPos(cfg)) : [], splitLines(content)),
      changes: fullChanges(),
    };
  } else {
    const merged = mergeConfig(cfg, comp, state.answers?.managed, decisions.decide);
    if (merged.blocked) {
      config = { mode: 'manual', content: fresh(), problems: merged.problems, items: comp, changes: merged.changes, diff: [] };
    } else {
      config = {
        mode: 'merge',
        content: merged.text,
        diff: unifiedDiff(cfg.lines.slice(0, endPos(cfg)), splitLines(merged.text)),
        changes: merged.changes,
      };
    }
  }

  decisions.validate(config);
  const init = { needed: !state.openspecDirExists, command: null };
  if (init.needed) init.command = initCommand(cli.project, cli.tools);
  const toWrite = templates.filter((t) => t.action === 'write' || t.action === 'update');
  // 手动合并时 agent 需要 content 作为参照；其余情况 diff 已经说明一切，不重复输出整份文件
  const conflicts = [
    ...config.changes.context.filter((c) => c.action === 'conflict').map((c) => `context「${c.key}」`),
    ...Object.values(config.changes.rules).flat().filter((c) => c.action === 'conflict').map((c) => `rules「${c.key}」`),
  ];
  const { content, ...publicConfig } = config;
  const plan = {
    devCompose: dev.result,
    conflicts: decisions.conflicts,
    project: cli.project,
    version: VERSION,
    stack: sel.stack,
    stackLabel: sel.stackDef.label,
    stackSource: sel.stackSource,
    profile: sel.profile,
    modules: sel.modules,
    options: sel.options,
    language: sel.language,
    verifyMode: sel.verify_mode,
    state: stateSummary(state),
    init,
    config: { file: CONFIG_REL, ...(config.mode === 'manual' ? config : publicConfig) },
    templates: templates.map(({ content: _c, ...rest }) => rest),
    hints: {
      summary: sel.stackDef.summary ?? '',
      notes: sel.stackDef.notes ?? [],
      commands: sel.stackDef.commands?.[sel.options.build?.value ?? ''] ?? {},
      unresolvedOptions: sel.unresolved.map((o) => ({ id: o.id, question: o.question, choices: o.choices ?? [] })),
      availableModules: listModules(assets, sel.stack),
    },
    counts: { ...counts(comp), templatesToWrite: toWrite.length },
    warnings: [
      ...sel.warnings,
      ...[...config.changes.context, ...Object.values(config.changes.rules).flat()]
        .filter((c) => c.previousKey && !['update','retained'].includes(c.action))
        .map((c) => '保留旧项目规则「' + c.previousKey + '」，未启用「' + c.key + '」。请核对是否与连续实施冲突。'),
      ...templates.filter((t) => t.action === 'conflict').map((t) => `模板 ${t.file} 被项目改过，保留项目版本；要恢复标准版加 --replace`),
      ...(conflicts.length > 0 ? [`${conflicts.join('、')} 是本技能上次写入、但项目后来改过的条目，已保留项目版本，可按 conflicts 逐项选择`] : []),
    ],
  };
  const priv = { dev, decisions, configContent: content, templates, comp, prevManaged: state.answers?.managed ?? null };
  return { plan, priv };
}

/** 记录本技能写进去、且当前仍是这个内容的条目指纹；下次重跑据此判断能不能安全更新。 */
function computeManaged(finalCfg, comp, prevManaged) {
  const managed = { context: {}, rules: {} };
  const ctxItems = finalCfg?.context?.items ?? [];
  for (const item of comp.context) {
    const ex = findExisting(ctxItems, item.key);
    if (ex?.text === item.text) managed.context[item.key] = sha16(item.text);
  }
  for (const art of RULE_ARTIFACTS) {
    managed.rules[art] = {};
    const items = finalCfg?.rules?.artifacts[art]?.items ?? [];
    for (const item of comp.rules[art]) {
      const ex = findExisting(items, item.key);
      if (ex?.text === item.text) managed.rules[art][item.key] = sha16(item.text);
    }
  }
  // 这次没进入组合、但上次由本技能写入且项目没动过的条目，继续跟踪
  for (const [key, hash] of Object.entries(prevManaged?.context ?? {})) {
    if (managed.context[key]) continue;
    const ex = findExisting(ctxItems, key);
    if (ex && sha16(ex.text) === hash) managed.context[key] = hash;
  }
  for (const art of RULE_ARTIFACTS) {
    const items = finalCfg?.rules?.artifacts[art]?.items ?? [];
    for (const [key, hash] of Object.entries(prevManaged?.rules?.[art] ?? {})) {
      if (managed.rules[art][key]) continue;
      const ex = findExisting(items, key);
      if (ex && sha16(ex.text) === hash) managed.rules[art][key] = hash;
    }
  }
  return managed;
}

function runApply(cli, assets) {
  const { plan, priv } = computePlan(cli, assets);
  if (!plan.state.openspecDir) throw new CliError(`项目里还没有 openspec/ 目录。先执行初始化，再重跑 apply：${plan.init.command}`);
  if (plan.config.mode === 'manual') {
    throw new CliError(`openspec/config.yaml 的布局无法自动合并，没有写入任何文件。请按 plan 输出的 config.content 手动按键合并。`, 2, plan.config.problems);
  }
  if(plan.devCompose.status==='INVALID') throw new CliError('开发配置校验失败，未写入');
  const written = cli.written = [];
  const targetOf = (rel) => path.join(cli.project, ...rel.split('/'));
  function guardDevelopmentFiles() {
    for(const [file,{before}] of Object.entries(priv.dev.files)) {
      const target=targetOf(file);
      const info=fs.lstatSync(target,{throwIfNoEntry:false});
      const parent=fs.lstatSync(path.dirname(target),{throwIfNoEntry:false});
      if (parent?.isSymbolicLink() || (info ? !info.isFile() || fs.readFileSync(target,'utf8')!==before : before!==undefined))
        throw new CliError('开发文件已变化，请重新 plan '+file);
    }
  }
  guardDevelopmentFiles();
  if (plan.config.mode !== 'merge' || plan.config.diff.length > 0) {
    writeFileAtomic(targetOf(CONFIG_REL), priv.configContent);
    written.push(CONFIG_REL);
  }
  for (const t of priv.templates) {
    if (t.action !== 'write' && t.action !== 'update') continue;
    writeFileAtomic(targetOf(t.file), t.content);
    written.push(t.file);
  }
  guardDevelopmentFiles();
  for (const [file,{text}] of Object.entries(priv.dev.files)) {
    writeFileAtomic(targetOf(file),text);
    written.push(file);
  }
  const after = readState(cli.project);
  const templateHashes = {};
  for (const t of priv.templates) {
    const target = targetOf(t.file);
    if (fs.existsSync(target) && readText(target) === t.content) templateHashes[path.basename(t.file)] = sha16(t.content);
  }
  const answers = {
    skill: 'openspec-bootstrap',
    version: VERSION,
    applied_at: new Date().toISOString(),
    selection: {
      stack: plan.stack,
      profile: plan.profile,
      modules: plan.modules,
      options: flatOptions(plan.options),
      language: plan.language,
    },
    devCompose: priv.dev.record,
    decisions: priv.decisions.saved,
    replacements: priv.decisions.replacements,
    managed: computeManaged(after.config, priv.comp, priv.prevManaged),
    templates: templateHashes,
  };
  const prior=after.answers;
  if (!prior || JSON.stringify({...answers,applied_at:prior.applied_at})!==JSON.stringify(prior)) {
    writeFileAtomic(targetOf(ANSWERS_REL), `${JSON.stringify(answers, null, 2)}\n`);
    written.push(ANSWERS_REL);
  }
  return {
    ok: true,
    project: cli.project,
    written,
    devCompose: plan.devCompose,
    conflicts: plan.conflicts,
    configMode: plan.config.mode,
    templates: plan.templates.map((t) => ({ file: t.file, action: t.action, reason: t.reason })),
    changes: plan.config.changes,
    selection: answers.selection,
    verifyMode: plan.verifyMode,
    counts: plan.counts,
    warnings: plan.warnings,
    hints: plan.hints,
  };
}

/**
 * 调用 openspec CLI。Windows 上 npm 生成的是 .cmd 垫片，不开 shell 无法直接执行；
 * 这里自己拼 cmd.exe 的命令行并逐个加引号，不走 shell: true（参数不转义，Node 也会告警）。
 */
export function runOpenSpec(args, cwd, env = process.env) {
  if (process.platform !== 'win32') {
    return spawnSync('openspec', args, { cwd, encoding: 'utf8', env });
  }
  const quote = (s) => `"${s.replaceAll('"', '""')}"`;
  const command = ['openspec', ...args].map((a) => (/^[\w.-]+$/.test(a) ? a : quote(a))).join(' ');
  return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
    cwd,
    encoding: 'utf8',
    env,
    windowsVerbatimArguments: true,
  });
}

function runVerify(cli, assets) {
  const state = readState(cli.project);
  const checks = [];
  if (!state.answers?.selection?.stack) {
    return {
      ok: false,
      project: cli.project,
      checks: [{ id: 'answers', ok: false, detail: `找不到 ${ANSWERS_REL}：请先运行 openspec-bootstrap 的 apply 命令生成配置记录` }],
    };
  }
  const sel = selectionFromAnswers(state, assets);
  sel.options = flatOptions(sel.options);
  const comp = compose(sel, assets);
  const missing = [];
  const modified = [];
  const omitted = [];
  function approvedOmission(scope,item) {
    const choice=state.answers.decisions?.[scope+'/'+item.key];
    if (cli.projectRules && choice?.choice==='keep' && choice.currentHash===digest('')
        && choice.proposedHash===digest(item.text)) {
      omitted.push(scope+'/'+item.key);
      return true;
    }
    return false;
  }
  function checkReplacement(scope, items, item) {
    if(!state.answers.replacements?.[scope+'/'+item.key]) return;
    const hits=items.filter(it=>findExisting([it],item.key) || (item.previousKey && findExisting([it],item.previousKey)));
    if(hits.length!==1 || hits[0].text!==item.text) missing.push(scope+' 未准确下发 '+item.key);
  }
  const cfg = state.config;
  if (!cfg) missing.push(`${CONFIG_REL} 不存在`);
  else {
    for (const item of comp.context) {
      checkReplacement('context',cfg.context?.items ?? [],item);
      const { ex } = matchItem(cfg.context?.items ?? [], item);
      if (!ex && approvedOmission('context',item)) continue;
      if (!ex) missing.push(`context 缺少「${item.key}」`);
      else if (ex.text !== item.text) modified.push(`context「${item.key}」`);
    }
    for (const art of RULE_ARTIFACTS) {
      for (const item of comp.rules[art]) {
        checkReplacement('rules/'+art,cfg.rules?.artifacts[art]?.items ?? [],item);
        const { ex } = matchItem(cfg.rules?.artifacts[art]?.items ?? [], item);
        if (!ex && approvedOmission('rules/'+art,item)) continue;
        if (!ex) missing.push(`rules.${art} 缺少「${item.key}」`);
        else if (ex.text !== item.text) modified.push(`rules.${art}「${item.key}」`);
      }
    }
  }
  checks.push({
    id: 'config',
    ok: missing.length === 0,
    missing,
    modifiedByProject: modified,
    omittedByDecision: omitted,
    detail: missing.length ? '' : omitted.length ? `已确认跳过 ${omitted.length} 项` : `计划内的 ${comp.context.length} 行 context 和 ${RULE_ARTIFACTS.reduce((s, a) => s + comp.rules[a].length, 0)} 条规则都在`,
  });
  const vars = { ...assets.templateVars, ...(sel.stackDef.template_vars ?? {}) };
  const tplMissing = [];
  const tplModified = [];
  for (const name of assets.templates) {
    const target = path.join(state.project, ...TEMPLATES_REL.split('/'), name);
    if (!fs.existsSync(target)) {
      tplMissing.push(name);
      continue;
    }
    if (readText(target) !== renderVars(readText(path.join(assets.templatesDir, name)), vars)) tplModified.push(name);
  }
  checks.push({
    id: 'templates',
    ok: tplMissing.length === 0,
    missing: tplMissing,
    modifiedByProject: tplModified,
    detail: tplMissing.length ? '' : `${assets.templates.length} 个分级模板都在`,
  });
  if (cli.change) {
    if (!/^[\w.-]+$/.test(cli.change)) throw new CliError('--change 只接受 change 名（字母、数字、- _ .）');
    const delivered = [];
    for (const art of [...RULE_ARTIFACTS, 'apply']) {
      const res = runOpenSpec(['instructions', art, '--change', cli.change, '--json'], cli.project);
      if (res.error || res.status !== 0) {
        checks.push({ id: 'openspec-cli', ok: false, detail: `openspec instructions ${art} 执行失败：${(res.stderr || res.error?.message || '').trim().slice(0, 300)}` });
        break;
      }
      let json;
      try {
        json = JSON.parse(res.stdout);
      } catch {
        checks.push({ id: 'openspec-cli', ok: false, detail: `openspec instructions ${art} 的输出不是 JSON` });
        break;
      }
      const scope=art==='apply'?'context':'rules/'+art;
      const want = (art === 'apply' ? comp.context : comp.rules[art])
        .filter(item=>!omitted.includes(scope+'/'+item.key));
      const hay = art === 'apply' ? [String(json.context ?? '')] : (json.rules ?? []).map(String);
      const lack = want.filter(({key,previousKey,text})=>{
        if(state.answers.replacements?.[scope+'/'+key])
          return !hay.some(h=>h.includes(text)) || (previousKey && hay.some(h=>h.includes(previousKey)));
        return !hay.some(h=>h.includes(key) || (previousKey && h.includes(previousKey)));
      }).map(it=>it.key);
      delivered.push({ artifact: art, expected: want.length, delivered: want.length - lack.length, lacking: lack });
    }
    if (delivered.length === RULE_ARTIFACTS.length + 1) {
      checks.push({ id: 'openspec-cli', ok: delivered.every((d) => d.lacking.length === 0), delivered, detail: `openspec 实际下发的规则与计划一致` });
    }
  }
  return {
    ok: checks.every((c) => c.ok),
    project: cli.project,
    selection: { stack: sel.stack, profile: sel.profile, modules: sel.modules },
    checks,
    note: cli.change ? '' : '想确认 OpenSpec 实际下发了这些规则，加 --change <已有的 change 名>',
  };
}

// ---------------------------------------------------------------- 命令行

const VALUE_OPTS = new Set(['stack', 'profile', 'modules', 'language', 'assets', 'tools', 'change', 'set', 'decisions']);

export function parseArgs(argv) {
  const opts = { _: [], set: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--project-rules') {
      opts.projectRules = true;
      continue;
    }
    if (a === '--replace') {
      opts.replace = true;
      continue;
    }
    if (a === '--help' || a === '-h') {
      opts.help = true;
      continue;
    }
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (m) {
      const [, name, inline] = m;
      if (!VALUE_OPTS.has(name)) throw new CliError(`未知参数 --${name}；用 --help 查看用法`);
      const value = inline !== undefined ? inline : argv[i += 1];
      if (value === undefined) throw new CliError(`--${name} 缺少取值`);
      if (name === 'set') {
        const eq = value.indexOf('=');
        if (eq <= 0) throw new CliError(`--set 要写成 key=value，收到 ${value}`);
        opts.set[value.slice(0, eq)] = value.slice(eq + 1);
      } else {
        opts[name] = value;
      }
      continue;
    }
    if (a.startsWith('-')) throw new CliError(`未知参数 ${a}；用 --help 查看用法`);
    opts._.push(a);
  }
  return opts;
}

const HELP = `openspec-bootstrap ${VERSION}：把 OpenSpec 纪律配置装进项目（零依赖，Node.js 22.20+）

用法：
  node bootstrap.mjs detect  <项目路径>
  node bootstrap.mjs plan    <项目路径> [选项]
  node bootstrap.mjs apply   <项目路径> [选项]
  node bootstrap.mjs verify  <项目路径> [--change <change 名>]

命令：
  detect   探测技术栈和项目状态，只读不写
  plan     生成计划：将写入的 config 差异、模板动作、初始化命令。不写任何文件
  apply    按计划写入 config.yaml、templates/、bootstrap.json（项目需已有 openspec/ 目录）
  verify   校验安装结果；加 --change 时再核对 OpenSpec 实际下发的规则

选项（plan / apply）：
  --stack <id>        技术栈，覆盖探测结果。见 detect 的 availableStacks
  --profile <p>       standard 或 full。默认：新项目 full，已有自定义配置的项目 standard
  --modules <a,b>     选装模块，逗号分隔；--modules none 关闭。默认不装
  --set <key=value>   栈选项，如 --set build=gradle，可重复。generic 可用 --set verify_mode=walkthrough
  --language <语言>   产物语言，默认 简体中文
  --decisions <file>  按 conflicts 逐项选择 keep / replace / merge，可附 devCompose
  --replace           已有自定义配置时整体替换（默认按键增量合并）
  --tools <ids>       仅供拼初始化命令用，默认 agents
  --project-rules     联动同级 project-rules，升级前审核已有规则

输出：JSON 写到 stdout，错误写到 stderr。退出码 0 成功，1 输入有误，2 配置布局需要手动合并。`;

async function main(argv) {
  let result,cli;
  try {
    const [cmd, ...rest] = argv;
    if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
      process.stdout.write(`${HELP}\n`);
      return;
    }
    if (cmd === '--version') {
      process.stdout.write(`${VERSION}\n`);
      return;
    }
    if (!['detect', 'plan', 'apply', 'verify'].includes(cmd)) throw new CliError(`未知命令 ${cmd}；可用：detect、plan、apply、verify`);
    cli = parseArgs(rest);
    if (cli.help) {
      process.stdout.write(`${HELP}\n`);
      return;
    }
    const project = cli._[0];
    if (!project) throw new CliError(`${cmd} 需要项目路径`);
    if (cli._.length > 1) throw new CliError(`只接受一个项目路径，收到 ${cli._.length} 个`);
    cli.project = path.resolve(project);
    if (!fs.existsSync(cli.project) || !fs.statSync(cli.project).isDirectory()) throw new CliError(`项目路径不是目录：${cli.project}`);
    if (cli.decisions) {
      if (!['plan','apply'].includes(cmd) || cli.replace) throw new CliError('--decisions 仅用于增量 plan/apply');
      cli.choices = JSON.parse(readText(cli.decisions));
      if (!cli.choices || typeof cli.choices !== 'object' || Array.isArray(cli.choices)
          || Object.keys(cli.choices).some(k=>!['rules','devCompose'].includes(k) && !(cli.projectRules && k==='projectRules'))) throw new CliError('无效决策文件');
    }
    cli.tools ??= 'agents';
    const assets = loadAssets(cli.assets ? path.resolve(cli.assets) : DEFAULT_ASSETS_DIR);
    let projectRules, inspectRules;
    if (cli.projectRules) {
      if (cli.replace) throw new CliError('--project-rules 禁止与 --replace 组合');
      const url=new URL('../../project-rules/scripts/rules.mjs',import.meta.url);
      if (!fs.existsSync(url)) throw new CliError('缺少同级 project-rules 技能');
      const {run}=await import(url.href);
      inspectRules = op => {
        try { return run(op,cli.project,cli.choices?.projectRules); }
        catch (e) { throw new CliError(e.message); }
      };
      projectRules=inspectRules(cmd==='apply'?'plan':cmd);
      if (cmd==='apply' && projectRules.status!=='READY')
        throw new CliError('项目规则未确认或无法校验，未写入，请重新 plan');
    }
    const adapter = fileURLToPath(new URL('../../test-environment/scripts/project.mjs', import.meta.url));
    function inspect(op) {
      const child=spawnSync(process.execPath,[adapter,op,cli.project],{encoding:'utf8',windowsHide:true});
      return child.stdout?.trim() ? JSON.parse(child.stdout) : {status:'REVIEW_REQUIRED',reason:'adapter-failed'};
    }
    if (fs.existsSync(adapter)) cli.environment=inspect(cmd==='apply'?'plan':cmd==='verify'?'detect':cmd);
    if (cmd === 'detect') {
      const state = readState(cli.project);
      const det = detect(cli.project, assets);
      const stackDef = det.stack === null ? null : det.stack === 'generic' ? GENERIC_STACK : assets.stacks.find((s) => s.id === det.stack);
      const cand = det.candidates.find((c) => c.id === det.stack);
      const { options, unresolved } = stackDef ? pickOptions(stackDef, cand, cli.set, state.answers?.selection?.options) : { options: {}, unresolved: [] };
      result = {
        project: cli.project,
        stack: det.stack,
        confidence: det.confidence,
        candidates: det.candidates.map(({ sets, conflicts, ...c }) => ({ ...c, detectedOptions: sets, conflictingOptions: conflicts })),
        options,
        unresolved,
        state: stateSummary(state),
        availableStacks: listStacks(assets),
        availableModules: listModules(assets, det.stack ?? 'generic'),
        next: det.confidence === 'high'
          ? `探测到 ${det.stack}，可以直接 plan`
          : `技术栈${det.stack ? `有歧义` : `探测不到`}，需要用户确认后用 --stack 指定`,
      };
    } else if (cmd === 'plan') {
      result = computePlan(cli, assets).plan;
    } else if (cmd === 'apply') {
      if (cli.projectRules && computePlan(cli,assets).plan.conflicts.length)
        throw new CliError('OpenSpec 规则尚未确认，未写入，请重新 plan');
      result = runApply(cli, assets);
    } else {
      result = runVerify(cli, assets);
    }
    if(cmd==='verify' && result.selection) {
      const preview=computePlan(cli,assets).plan;
      result.conflicts=preview.conflicts;
      if (cli.projectRules && preview.conflicts.length) result.ok=false;
      result.devCompose=preview.devCompose;
    }
    result.devCompose ??= development(cli.project,cli.environment?.middleware,null,readState(cli.project).answers?.devCompose).result;
    if(cli.environment){
      result.testEnvironment = cli.environment;
      if(cmd==='apply' && result.devCompose.status==='GENERATE' && cli.environment.status!=='AUTO_ADAPTABLE')
        result.testEnvironment=inspect('detect');
      if(cmd==='apply' && cli.environment.status==='AUTO_ADAPTABLE'){
        result.testEnvironment=inspect('apply');
        result.written.push(...(result.testEnvironment.written ?? []));
        if(result.testEnvironment.status!=='READY') result.ok=false;
      }
    }
    if(result.devCompose.status==='INVALID') result.ok=false;
    if (cli.projectRules) {
      if (cmd==='apply' && result.ok!==false) {
        projectRules=inspectRules('apply');
        result.written.push(...projectRules.written);
      }
      result.projectRules=projectRules;
      if (projectRules.ok===false) result.ok=false;
    }
    if(cmd==='verify' && ['MODIFIED','UNSAFE'].includes(result.devCompose.status)){
      result.checks.push({id:'dev-compose',ok:false,detail:result.devCompose.status});
      result.ok=false;
    }
  } catch (e) {
    if(cli?.written?.length) process.stderr.write('已写入 '+cli.written.join(', ')+'，请重新 plan 核对剩余变更。\n');
    if (e instanceof CliError || e instanceof SyntaxError || /^invalid-dev-/.test(e.message)) {
      process.stderr.write(`错误：${e.message}\n`);
      process.exitCode = e.code ?? 1;
      return;
    }
    if (e?.code === 'ENOENT') {
      process.stderr.write(`错误：找不到文件或目录：${e.path ?? ''}\n`);
      process.exitCode = 1;
      return;
    }
    throw e;
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result && result.ok === false) process.exitCode = 1;
}

// ZCode 和 Claude 通过目录联接加载技能，argv 路径可能与模块的真实路径不同。
if (import.meta.main) {
  await main(process.argv.slice(2));
}
