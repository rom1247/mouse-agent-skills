import {refuse} from './workspace.mjs';

// Hints are supplied by the parent after reading the spec. Never infer affinity from batch numbers.
export function schedule(s,hints){
  const remaining=Object.keys(s.batches??{}).filter(g=>!s.completedBatches.includes(g));
  const unavailable=g=>s.batches[g].some(t=>s.envBlockedTasks?.includes(t));
  const plans=[];
  let last;
  for(const g of remaining){
    if(unavailable(g)){last=null;continue;}
    const h=hints?.[g];
    if(!h||!Array.isArray(h.shared)||!h.shared.every(k=>typeof k==='string'&&k.trim())||
       !Array.isArray(h.query)||!h.query.length||!h.query.every(k=>typeof k==='string'&&/^[\w$.-]+(?:#[\w$]+)?$/.test(k))||
       h.split&&!['module','capacity','diagnosis','retry','blocked'].includes(h.split)) refuse('invalid-schedule');
    const common=last?.shared.filter(k=>h.shared.includes(k))??[];
    const resuming=Object.hasOwn(s.deferredGroups??{},g);
    if(common.length&&!h.split&&!resuming){
      plans.at(-1).groups.push(g);
      plans.at(-1).reasons.push({group:g,shared:common});
    }else plans.push({groups:[g],reasons:[{group:g,split:resuming?'resume':h.split??(last?'independent':'start')}]});
    last=resuming?null:h;
  }
  return plans;
}
export function dispatchPlan(s,groups,reason){
  if(reason&&!['capacity','diagnosis','retry','blocked','module'].includes(reason)) refuse('invalid-split');
  const hints=s.routing;
  if(!hints) refuse('schedule-required');
  const plan=schedule(s,hints).find(p=>p.groups[0]===groups[0]);
  if(!plan||groups.some((g,i)=>plan.groups[i]!==g)) refuse('schedule-mismatch');
  if(groups.length!==plan.groups.length&&!['capacity','diagnosis','retry','blocked','module'].includes(reason))
    refuse('split-reason-required');
  return {reasons:plan.reasons.slice(0,groups.length),splitAfter:reason,
    query:[...new Set(groups.flatMap(g=>hints[g].query))]};
}
