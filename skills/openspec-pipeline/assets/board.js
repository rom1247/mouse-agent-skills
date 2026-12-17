'use strict';
const $=id=>document.getElementById(id);
const esc=s=>String(s??'—').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt=v=>v==null?'—':v.toLocaleString('zh-CN');
const time=v=>v?new Date(v).toLocaleTimeString('zh-CN',{hour12:false}):'—';
const duration=n=>n>60000?Math.floor(n/60000)+' 分 '+Math.floor(n%60000/1000)+' 秒':(n/1000).toFixed(1)+' 秒';
const phases={plan:'生成规格',validate:'规格校验',specReview:'规格对账',specFix:'修复规格',work:'编码',test:'单项验收',
  regression:'全量回归',reviewA:'审查 A · 完整性',reviewB:'审查 B · 缺陷',fix:'修复代码',deliver:'交付检查',complete:'已结束'};
const reasons={passed:'通过',blocked:'发现阻塞',pause:'已暂停',takeover:'已接管','main-changed':'主分支或主工作区已变化',
  'repair-limit':'达到修复轮数上限','invalid-review':'审查回执无效',scope:'改动超出授权范围','test-failed':'验收失败',
  interrupted:'进程中断',timeout:'执行超时',permission:'权限不足','rate-limit':'触发限流'};
const labels={running:'运行中',attention:'需处理',done:'已结束'};
const kind=r=>r.delivery==='manual'?'attention':r.state==='done'?'done':r.state==='running'?'running':'attention';
const tag=r=>'<span class="tag '+kind(r)+'">'+labels[kind(r)]+'</span>';
const pct=r=>r.total?Math.floor(r.completed.length*100/r.total):null;
const progress=r=>'<progress aria-label="任务验收进度" max="100" '+(r.total?'value="'+pct(r)+'"':'')+'></progress>';
const usageKeys=['input','output','cacheRead','cacheWrite'];
const usageNames=['输入','输出','缓存读取','缓存写入'];
const count=(items,key)=>{
  const values=items.map(a=>a.tokens[key]).filter(Number.isFinite);
  return values.length?values.reduce((a,b)=>a+b,0):null;
};
let data,selected,tab=0,notifications=false,busy=false;
const previous=new Map();
function status(r) {
  if (r.delivery==='manual') return '待人工合回';
  if (r.state==='done') return r.delivery==='merged'?'已合回主分支':r.delivery==='review'?'已出报告 · 未提交':'任务验收结束';
  if (r.request) return '等待当前命令结束';
  if (r.retryAt) return '等待重试';
  return (r.active?.recheck?'复验 · ':'')+(phases[r.active?.phase]||phases[r.stage]||'准备执行')+
    (r.active && !Object.hasOwn(phases,r.active.task)?' · '+r.active.task:'');
}
function table(headers,rows) {
  if (!rows.length) return '<p class="blank">尚无已结束的记录</p>';
  return '<div class="table"><table><thead><tr>'+headers.map(v=>'<th>'+v+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function content(r) {
  const attempts=r.attempts;
  if (tab===0) return table(['时间','任务 / 阶段','结果','耗时','通过用例','发现'],
    [...attempts].reverse().map(a=>[time(a.ended),(a.recheck?'复验 ':'')+(phases[a.task]||a.task),
      reasons[a.reason]||a.reason,duration(a.ended-a.started),a.verified,a.issues]));
  if (tab===1) return table(['任务','进度','尝试次数','输入','输出'],(r.tasks||r.completed).map(id=>{
    const entries=attempts.filter(a=>a.task===id);
    return [id,r.completed.includes(id)?'已验收':r.active?.task===id?status(r):entries.length?'待复验':'待执行',
      entries.length,fmt(count(entries,'input')),fmt(count(entries,'output'))];
  }));
  const groups=new Map();
  for (const a of attempts) {
    if (['validate','regression','deliver'].includes(a.task)||a.recheck) continue;
    const key=(a.model||a.executor)+' · '+(phases[a.task]||a.task);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(a);
  }
  return table(['模型或引擎 · 任务',...usageNames],[...groups].map(([key,items])=>[key,...usageKeys.map(k=>fmt(count(items,k)))]));
}
function detail(r) {
  const box=$('details');
  if (!r) {
    box.innerHTML='<div class="empty"><svg width="210" height="74" viewBox="0 0 210 74" fill="none" aria-hidden="true"><path d="M22 37h47c20 0 20-23 38-23h37m-75 23c20 0 20 23 38 23h37m0-46c26 0 18 23 45 23m-45 23c26 0 18-23 45-23" stroke="#9bbeb4" stroke-width="3"/><g stroke="#197760" stroke-width="3" fill="#e5f4ed"><circle cx="22" cy="37" r="9"/><circle cx="144" cy="14" r="9"/><circle cx="144" cy="60" r="9"/><circle cx="189" cy="37" r="9"/></g></svg><h2>'+
      (data.runs.length?'没有匹配的流水线':'等待第一条流水线')+'</h2>'+(data.runs.length?'切换状态筛选以查看其他工作区。':'在所选仓库启动独立 CLI 后，这里会自动显示进度。')+'</div>';
    return;
  }
  const index=['plan validate specReview specFix','work','regression','reviewA reviewB fix','deliver complete'].findIndex(s=>s.split(' ').includes(r.stage));
  const steps=r.stage?'<div class="steps">'+['规格','任务验收','回归','双审查','交付'].map((name,i)=>
    '<div class="step '+(i<index||r.state==='done'?'past':i===index?'now':'')+'">'+(i<index||r.state==='done'?'✓ ':'')+name+'</div>').join('')+'</div>':'';
  const reason=r.reason || (r.delivery==='manual'?'请复核已生成的提交，再手动合回。':'');
  const scroll=box.querySelector('.table');
  const old=scroll && [scroll.scrollTop,scroll.scrollLeft];
  box.innerHTML='<div class="row"><h2>'+esc(r.change)+'</h2>'+tag(r)+'</div>'+
    '<div class="meta">'+esc(r.repo)+' / '+esc(r.branch)+' · '+esc(r.engine||r.attempts[0]?.executor)+(r.commit?' · '+esc(r.commit.slice(0,10)):'')+'</div>'+
    '<div class="summary"><div class="row"><strong>'+esc(status(r))+'</strong><small class="right">任务验收 '+r.completed.length+' / '+fmt(r.total)+
    (r.total?' · '+pct(r)+'%':'')+'</small></div>'+progress(r)+'</div>'+steps+
    (reason?'<div class="note">'+esc(reasons[reason]||reason)+'</div>':'')+
    '<div class="row"><h3>Token 用量</h3><small class="right">'+(r.started?'用时 '+duration((r.state==='running'?data.time:r.updated||data.time)-r.started):'')+'</small></div>'+
    '<div class="metrics">'+usageKeys.map((key,i)=>'<div><small>'+usageNames[i]+'</small><b>'+fmt(count(r.attempts,key))+'</b></div>').join('')+'</div>'+
    '<p class="hint">仅汇总已结束调用的已知值。— 表示未上报，缓存与输入可能重叠。</p>'+
    '<div class="tabs">'+['执行记录','任务清单','用量明细'].map((title,i)=>'<button class="'+(i===tab?'active':'')+'" data-tab="'+i+'">'+title+'</button>').join('')+'</div>'+content(r);
  const current=box.querySelector('.table');
  if (current && old) current.scrollTo(old[1],old[0]);
}
function render() {
  if (!data) return;
  const all=data.runs, filter=$('filter').value;
  const rows=all.filter(r=>!filter || kind(r)===filter);
  $('stats').innerHTML=['','running','attention','done'].map(k=>'<div><span class="'+(k?'dot '+k:'')+'">'+(labels[k]||'全部流水线')+'</span><strong>'+
    (k?all.filter(r=>kind(r)===k).length:all.length)+'</strong></div>').join('');
  const r=rows.find(v=>v.id===selected)||rows[0];
  selected=r?.id;
  $('runs').innerHTML=rows.map(v=>'<button class="run" data-id="'+esc(v.id)+'" aria-pressed="'+(selected===v.id)+'"><small>'+esc(v.repo)+'</small>'+
    '<span class="row"><b>'+esc(v.change)+'</b>'+tag(v)+'</span>'+progress(v)+'<small>'+esc(status(v))+' · '+v.completed.length+'/'+fmt(v.total)+'</small></button>').join('')||
    '<p class="blank">暂无记录</p>';
  detail(r);
}
async function update() {
  if (busy) return;
  busy=true;
  try {
    const response=await fetch('/api/runs',{signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error();
    data=await response.json();
    $('stamp').textContent=data.repositories+' 个仓库 · '+time(data.time)+' 更新';
    $('connection').className='right live';
    $('connection').textContent='实时同步';
    $('warning').hidden=!data.errors;
    $('warning').textContent=data.errors+' 个数据库暂时无法读取，稍后自动重试。';
    for (const r of data.runs) {
      const key=r.id+'/'+r.started;
      if (notifications && kind(r)!=='running' && previous.get(key)!==kind(r)) {
        try {new Notification('OpenSpec · '+labels[kind(r)],{body:r.change+' · '+(r.reason||status(r)),tag:key});} catch {}
      }
      previous.set(key,kind(r));
    }
    render();
  } catch {
    $('connection').className='right off';
    $('connection').textContent='连接中断';
    $('warning').hidden=false;
    $('warning').textContent='未能刷新，保留上次结果。正在重试。';
  } finally {busy=false;}
}
$('runs').onclick=e=>{const b=e.target.closest('button');if(b){selected=b.dataset.id;tab=0;render();}};
$('details').onclick=e=>{if(e.target.dataset.tab!==undefined){tab=Number(e.target.dataset.tab);render();}};
$('filter').onchange=render;
$('refresh').onclick=update;
$('notify').onclick=async()=>{
  if (!('Notification' in window)) { $('notify').textContent='浏览器不支持通知';return; }
  notifications=!notifications && await Notification.requestPermission()==='granted';
  $('notify').textContent=notifications?'关闭桌面通知':Notification.permission==='denied'?'通知权限已禁用':'开启桌面通知';
};
update();
setInterval(update,3000);
