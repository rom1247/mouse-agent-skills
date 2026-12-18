import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {git,hash,refuse} from './workspace.mjs';

// Store only file names and fingerprints. Never include file contents or absolute paths in a prompt.
export function indexProject() {
  const common=git('rev-parse','--path-format=absolute','--git-common-dir').trim();
  const root=fs.realpathSync(git('rev-parse','--show-toplevel').trim());
  if(root!==fs.realpathSync('.')) refuse('repository-root-required');
  const dir=git('rev-parse','--absolute-git-dir').trim();
  const file=path.join(dir,'pipeline-index.json');
  const shared=path.join(common,'pipeline-index.json');
  const entries=git('ls-files','-z','--cached','--others','--exclude-standard').split('\0')
    .filter(f=>f&&!/[\r\n]/.test(f)&&!f.startsWith('openspec/changes/')&&
      /(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|pom\.xml|build\.gradle(?:\.kts)?|package\.json|[^/]*(?:Base|Test|IT|Handler|Exception|Utils?|Common|Config|Response|Controller|Service|Repository|Support|Fixture|Client|Helper|Adapter)[^/]*\.(?:java|kt|ts|py))$/.test(f));
  const index={};
  for(const f of entries) {
    if(!fs.lstatSync(f,{throwIfNoEntry:false})?.isFile()||fs.realpathSync(f)!==path.resolve(f)) continue;
    index[f]=hash(fs.readFileSync(f));
  }
  const previous=fs.existsSync(file)?file:shared;
  const old=fs.existsSync(previous)?JSON.parse(fs.readFileSync(previous,'utf8')):{};
  const changed=[...new Set([...Object.keys(old),...Object.keys(index)])].filter(k=>old[k]!==index[k]);
  if(changed.length||!fs.existsSync(file)) {
    const tmp=file+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(index,null,2),{flag:'wx'});
    fs.renameSync(tmp,file);
  }
  return {file,entries:Object.keys(index).length,changed:changed.length,sample:changed.slice(0,12)};
}
if(import.meta.main) console.log(JSON.stringify(indexProject()));
