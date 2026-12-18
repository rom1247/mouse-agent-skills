// Merge only a reviewed, already committed prerequisite archive from its own linked tree.
import {git,refuse,Refusal,databasePath} from './workspace.mjs';
import {withDeliveryLock} from './delivery.mjs';
import fs from 'node:fs';

function merge(current,prior,branch,base,commit,...extra) {
  if(process.env.PIPELINE_RUNNING||extra.length||current===prior||!branch||
     ![current,prior].every(x=>/^[\w][\w-]*$/.test(x??''))||
     ![base,commit].every(x=>/^[a-f0-9]{40,64}$/.test(x??''))) refuse('usage');
  if(fs.existsSync(databasePath())) refuse('wrong-workspace');
  const main=git('worktree','list','--porcelain','-z').split('\0')[0].slice(9);
  if(git('rev-parse','HEAD').trim()!==commit||git('show','-s','--format=%P',commit).trim()!==base||
     git('status','--porcelain')||git('-C',main,'branch','--show-current').trim()!==branch||
     git('-C',main,'rev-parse','HEAD').trim()!==base||git('-C',main,'status','--porcelain')) refuse('main-changed');
  const dir='openspec/changes/'+prior+'/';
  const archived=new RegExp('^openspec/changes/archive/\\d{4}-\\d{2}-\\d{2}-'+prior+'/');
  const files=git('diff','--no-renames','--name-only','-z',base,commit).split('\0').filter(Boolean);
  const specs=git('ls-tree','-r','--name-only','-z',base,'--',dir+'specs/').split('\0')
    .filter(Boolean).map(f=>'openspec/'+f.slice(dir.length));
  if(!files.includes(dir+'tasks.md')||fs.existsSync(dir)||!files.some(f=>archived.test(f)&&f.endsWith('/tasks.md'))||
     !files.some(f=>specs.includes(f))||files.some(f=>!f.startsWith(dir)&&!archived.test(f)&&!specs.includes(f)))
    refuse('archive-scope');
  git('-C',main,'merge','--ff-only','--no-overwrite-ignore',commit);
  if(git('-C',main,'rev-parse','HEAD').trim()!==commit) refuse('merge-mismatch');
  return {archived:prior,commit};
}
try { console.log(JSON.stringify(withDeliveryLock(()=>merge(...process.argv.slice(2))))); }
catch(e) { console.log(JSON.stringify({error:e instanceof Refusal?e.message:'archive-failed'}));process.exitCode=1; }
