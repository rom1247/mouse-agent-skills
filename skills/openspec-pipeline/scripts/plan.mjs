// Compile a trusted task manifest without launching an executor or changing the repository.
import fs from 'node:fs';
import path from 'node:path';
import {git,validate,refuse,Refusal} from './workspace.mjs';
import {resolveEntry} from './executor.mjs';
import {settings} from './progress.mjs';

function prepare(engine,input,output,flag,...rest) {
  if(process.env.PIPELINE_RUNNING||!['auto','claude','zcode','codex'].includes(engine)||
    !input||!output||rest.length||(flag&&flag!=='--no-merge')) refuse('usage');
  const root=fs.realpathSync(git('rev-parse','--show-toplevel').trim());
  const parent=fs.realpathSync(path.dirname(path.resolve(output)));
  const relative=path.relative(root,parent);
  const outside=path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep);
  if(root!==fs.realpathSync('.')||!outside) refuse('plan-outside-repo');
  const manifest=JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,''));
  const {change,tasks,specFiles,regression}=manifest;
  if(!/^[a-zA-Z0-9][\w-]*$/.test(change??'')) refuse('invalid-change');
  const {CLAUDECODE,CODEX_THREAD_ID}=process.env;
  const host=CLAUDECODE && CODEX_THREAD_ID ? null : CLAUDECODE ? 'claude' : CODEX_THREAD_ID ? 'codex' : null;
  const kind=engine==='auto'?manifest.executor?.kind??host:engine;
  if(!kind||(manifest.executor&&manifest.executor.kind!==kind)) refuse('engine-required');
  const plan={change,tasks,baseSha:git('rev-parse','HEAD').trim(),branch:'pipeline/'+change,
    timeoutMs:manifest.timeoutMs??1200000,executor:manifest.executor??{kind,command:[kind]},
    progress:manifest.progress??{target:'local'},
    pipeline:{mainBranch:git('branch','--show-current').trim(),specFiles,regression,
      delivery:flag?'review':manifest.delivery??'ff-only'}};
  validate(plan);
  settings(plan.progress);
  resolveEntry(plan.executor);
  const dir='openspec/changes/'+change+'/';
  if(fs.existsSync(dir+'workflow-state.json')) refuse('native-checkpoint');
  if(!fs.existsSync(dir+'explore.md')||git('status','--porcelain','--',dir)) refuse('commit-spec-first');
  git('ls-files','--error-unmatch','--',dir+'explore.md');
  fs.writeFileSync(output,JSON.stringify(plan,null,2)+'\n',{flag:'wx'});
  return {plan:path.resolve(output),kind,delivery:plan.pipeline.delivery,tasks:tasks.length,launched:false};
}
try { console.log(JSON.stringify(prepare(...process.argv.slice(2)))); }
catch(e) { console.log(JSON.stringify({error:e instanceof Refusal?e.message:'plan-failed'}));process.exitCode=1; }
