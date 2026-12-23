import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { detect, render } from './java.mjs';

const STATE = '.agents/project-rules.json';
const hash = text => createHash('sha256').update(JSON.stringify(text)).digest('hex');
const known = /^(AGENTS\.md|\.agents\/rules\/(coding|application|domain|infrastructure|interfaces|persistence|testing)\.md)$/;

function workspace(root) {
  function target(id) {
    let file = root;
    for (const part of id.split('/')) {
      if (!part || /[:\\]/.test(part) || part==='.' || part==='..') throw Error('非法路径 '+id);
      file = path.join(file,part);
      const stat = fs.lstatSync(file,{throwIfNoEntry:false});
      if (stat?.isSymbolicLink()) throw Error('拒绝链接 '+id);
    }
    return file;
  }
  function read(id) {
    const file = target(id);
    if (!fs.existsSync(file)) return null;
    if (!fs.statSync(file).isFile()) throw Error('非普通文件 '+id);
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(fs.readFileSync(file));
  }
  function list(dir) {
    if (!fs.existsSync(target(dir))) return [];
    return fs.readdirSync(target(dir),{withFileTypes:true}).flatMap(e=>{
      const id = dir+'/'+e.name;
      if (e.isSymbolicLink()) throw Error('拒绝链接 '+id);
      return e.isDirectory() ? list(id) : /\.md$/i.test(id) ? [id] : [];
    }).sort();
  }
  function write(id,before,after) {
    const file = target(id);
    if (read(id)!==before) throw Error('文件已变化，请重新 plan '+id);
    if (after===null) return fs.unlinkSync(file);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    if (before===null) return fs.writeFileSync(file,after,{flag:'wx'});
    const tmp = file+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,after,{flag:'wx',mode:fs.statSync(file).mode});
    try { fs.renameSync(tmp,file); } finally { fs.rmSync(tmp,{force:true}); }
  }
  return {read,list,write};
}

function validate(files,read) {
  const errors = [];
  const entry = files['AGENTS.md'];
  if (!entry?.trim()) errors.push('缺少 AGENTS.md');
  if (Buffer.byteLength(entry??'')>32768) errors.push('AGENTS.md 超过 32 KiB');
  for (const match of (entry??'').matchAll(/\.(?:agents|claude|zcode)\/(?:rules|skills)\/[\w./-]+\.md\b/g)) {
    const id=match[0];
    const content=Object.hasOwn(files,id) ? files[id] : read(id);
    if (!content?.trim()) errors.push('引用缺失 '+id);
  }
  return [...new Set(errors)];
}

export function run(op,root,choices=[]) {
  if (!['detect','plan','apply','verify'].includes(op) || !fs.statSync(root).isDirectory()) throw Error('需要 detect|plan|apply|verify 和项目目录');
  const {read,list,write} = workspace(root);
  const source = read(STATE);
  const state = source===null ? {version:1,files:{}} : JSON.parse(source);
  if (state?.version!==1 || !state.files || typeof state.files!=='object' || Array.isArray(state.files))
    throw Error('无法识别规则记录，请手动核对 '+STATE);
  for (const [id,value] of Object.entries(state.files)) {
    if ((!known.test(id) && !/^(CLAUDE\.md|\.claude\/(CLAUDE\.md|rules\/.+\.md))$/i.test(id))
        || ![value?.currentHash,value?.proposedHash].every(h=>/^[a-f0-9]{64}$/.test(h)))
      throw Error('无法识别规则记录 '+id);
  }
  const legacy = ['CLAUDE.md','.claude/CLAUDE.md',...list('.claude/rules')].filter(id=>read(id)!==null);
  const existing = list('.agents/rules');
  const facts = detect(root);
  const result = {facts,legacy,existing,bytes:Buffer.byteLength(read('AGENTS.md')??''),warnings:[...facts.warnings],written:[]};
  if (result.bytes>16384) result.warnings.push('入口超过 '+(result.bytes>24576?'24':'16')+' KiB');
  for (const id of ['CLAUDE.local.md','AGENTS.override.md','.claude/AGENTS.md'])
    if (read(id)!==null) result.warnings.push('检查入口优先级 '+id);
  if (op==='detect') return result;
  if (!facts.java) return {...result,status:'UNSUPPORTED',ok:false};
  const proposed = render(facts);
  const ids = new Set([...Object.keys(proposed),...Object.keys(state.files).filter(id=>known.test(id)),...legacy,...existing]);
  const current = Object.fromEntries([...ids].map(id=>[id,read(id)]));
  const next = {...current};
  const record = {version:1,files:{}};
  const changes = [];
  const pending = [];
  const clean = !source && !legacy.length && !existing.length && current['AGENTS.md']===null &&
    !result.warnings.length;
  if (!Array.isArray(choices)) throw Error('projectRules 必须是数组');
  const decisions = new Map(choices.map(d=>[d.id,d]));
  if (decisions.size!==choices.length) throw Error('重复决定');
  for (const id of ids) {
    const before = current[id];
    const after = proposed[id]??null;
    const prior = state.files[id];
    if (!known.test(id) && !legacy.includes(id)) continue;
    const currentHash = hash(before), proposedHash = hash(after);
    const unchanged = prior?.currentHash===currentHash && prior?.proposedHash===proposedHash;
    const kind = legacy.includes(id) ? 'legacy' : after===null ? 'remove' :
      before===null ? (prior?'restore':'add') : prior?.currentHash===currentHash ? 'update':'conflict';
    const item = {id,kind,currentHash,proposedHash};
    let action;
    if (before===after) action='same';
    else if (unchanged) action='retained';
    else if (clean && kind==='add') action='add';
    else {
      const d = decisions.get(id);
      Object.assign(item,{current:before,proposed:after});
      if (!d) {
        pending.push(id);
        changes.push({...item,action:'review'});
        continue;
      }
      if (d.currentHash!==currentHash || d.proposedHash!==proposedHash) throw Error('决定已过期 '+id);
      decisions.delete(id);
      action = d.choice;
      if (action==='merge') {
        if (after===null || typeof d.text!=='string' || !d.text.trim() || d.text.includes('\0'))
          throw Error('需要完整合并稿 '+id);
        item.merged = d.text;
        item.mergeHash = hash(d.text);
        if (d.mergeHash!==item.mergeHash) {
          pending.push(id);
          changes.push({...item,action:'confirm-merge'});
          continue;
        }
        next[id]=d.text;
      } else if (action!=='keep' && action!==(after===null?'delete':'replace')) throw Error('无效决定 '+id);
    }
    if (['replace','add','delete'].includes(action)) next[id]=after;
    if (next[id]!==null || after!==null) record.files[id]={currentHash:hash(next[id]),proposedHash};
    if (action!=='same') changes.push({...item,action,...(action==='add'?{proposed:after}:{})});
  }
  if (decisions.size) throw Error('未知或过期决定 '+[...decisions.keys()].join(', '));
  const verifying = op==='verify';
  const view = verifying ? current : next;
  const errors = validate(view,read);
  const retained = legacy.filter(id=>view[id]!==null);
  if (retained.length) result.warnings.push('保留旧入口或规则，需核对 Claude 加载行为');
  if (verifying && (!source || changes.some(c=>c.action==='add'))) errors.push('尚未完成初始化');
  const blocked = !!(pending.length || errors.length);
  Object.assign(result,{changes,pending,errors,retained,status:blocked?'REVIEW_REQUIRED':'READY',ok:op==='plan'||!blocked});
  if (op!=='apply' || blocked) return result;
  const data = JSON.stringify(record,null,2)+'\n';
  for (const id of ids) if(read(id)!==current[id]) throw Error('文件已变化 '+id);
  if (read(STATE)!==source) throw Error('记录已变化');
  // 新细则和入口先落盘，最后才移除逐个确认的旧文件。
  const order = id => next[id]===null ? 2 : id==='AGENTS.md' ? 1 : 0;
  for (const id of [...ids].sort((a,b)=>order(a)-order(b))) {
    if (current[id]===next[id]) continue;
    write(id,current[id],next[id]);
    result.written.push(id);
  }
  if (source!==data) {
    write(STATE,source,data);
    result.written.push(STATE);
  }
  return result;
}

if (import.meta.main) {
  try {
    const [op,root,flag,file,...extra] = process.argv.slice(2);
    if (!root || extra.length || (flag && (flag!=='--decisions' || !file || !['plan','apply'].includes(op))))
      throw Error('用法 rules.mjs detect|plan|apply|verify <目录> [--decisions <文件>]');
    const choices = file ? JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')).projectRules : [];
    if (!Array.isArray(choices)) throw Error('缺少 projectRules');
    const result = run(op,path.resolve(root),choices);
    console.log(JSON.stringify(result,null,2));
    if (result.ok===false) process.exitCode=1;
  } catch (e) { console.error(e.message); process.exitCode=1; }
}
