import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const compose='docker/docker-compose.yml';
const ignore='docker/.gitignore';
const hash=s=>createHash('sha256').update(s.replaceAll('\r\n','\n')).digest('hex');

function render(services,catalog,existingIgnore) {
  const lines=['services:'], volumes=[], env=[];
  for(const name of services){
    const {image,port}=catalog[name];
    const key=name.toUpperCase();
    lines.push('  '+name+':','    image: '+image,'    ports:',
      '      - "127.0.0.1:${'+key+'_PORT:-'+port+'}:'+port+'"','    environment:');
    env.push(key+'_PORT='+port);
    if(name==='mysql'){
      lines.push('      MYSQL_DATABASE: app','      MYSQL_USER: app',
        '      MYSQL_PASSWORD: ${MYSQL_PASSWORD:?required}',
        '      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD:?required}');
      env.push('MYSQL_PASSWORD=','MYSQL_ROOT_PASSWORD=');
    }else{
      lines.push('      REDIS_PASSWORD: ${REDIS_PASSWORD:?required}',
        '    command: ["sh", "-ec", \'exec redis-server --appendonly yes --requirepass "$$REDIS_PASSWORD"\']');
      env.push('REDIS_PASSWORD=');
    }
    lines.push('    volumes:', '      - '+name+'-data:'+(name==='mysql'?'/var/lib/mysql':'/data'));
    volumes.push('  '+name+'-data:');
  }
  const command='docker compose --env-file docker/.env -p <项目唯一名称> -f '+compose;
  const instructions=['# 本地开发环境','',
    '在项目根目录复制 docker/.env.example 为 docker/.env，填写不同的随机密码并按需调整端口。请勿提交 .env。若使用独立版 Compose，将 docker compose 换成 docker-compose。',
    '将下列命令中的 <项目唯一名称> 替换为本项目独有的小写英文名。','',
    '    '+command+' up -d','    '+command+' down','',
    '应用连接 127.0.0.1 和 .env 中的端口。停止后命名卷保留数据。修改 .env 不会重置已有 MySQL 数据卷中的密码。'];
  if(services.includes('mysql')) instructions.push('MySQL 库名和用户名均为 app，应用使用 MYSQL_PASSWORD。');
  if(services.includes('redis')) instructions.push('Redis 使用 REDIS_PASSWORD。');
  return {[compose]:[...lines,'volumes:',...volumes,''].join('\n'),
    'docker/.env.example':env.join('\n')+'\n','docker/README.md':instructions.join('\n')+'\n',
    [ignore]:/^(?:\/)?\.env\r?$/m.test(existingIgnore)?existingIgnore:
      existingIgnore+(existingIgnore&&!existingIgnore.endsWith('\n')?'\n':'')+'.env\n'};
}

// Validate only generated content. Never load a project's .env or execute its compose file.
function validate(text,root){
  const env={...process.env,MYSQL_PASSWORD:'check',MYSQL_ROOT_PASSWORD:'check',REDIS_PASSWORD:'check',
    MYSQL_PORT:'3306',REDIS_PORT:'6379',COMPOSE_DISABLE_ENV_FILE:'1'};
  for(const args of [['docker-compose'],['docker','compose']]){
    const [exe,...prefix]=args;
    const r=spawnSync(exe,[...prefix,'-p','bootstrapcheck','-f','-','config','--quiet'],
      {input:text,env,cwd:root,windowsHide:true,timeout:15000});
    if(r.error?.code==='ENOENT') continue;
    if(r.status===0) return 'passed';
    if(spawnSync(exe,[...prefix,'version'],{windowsHide:true,timeout:5000}).status===0) return 'failed';
  }
  return 'unavailable';
}

export function development(root,middleware,choice,prior) {
  const files={}, result={changes:[],recommended:[]};
  const finish=status=>({result:{...result,status},files,record:prior});
  if(choice && !['skip','generate'].includes(choice.choice)) throw Error('invalid-dev-choice');
  if(!middleware?.catalog) return finish('UNAVAILABLE');
  const {catalog,compose:found}=middleware;
  if(found.some(f=>f.unsafe)) return finish('UNSAFE');
  const recommended=result.recommended=Object.keys(catalog).filter(k=>middleware.project.includes(k));
  const signature=hash(JSON.stringify(recommended));
  const other=found.filter(f=>f.file!==compose || !prior?.hashes);
  if(other.length){
    result.existing=found;
    result.missing=recommended.filter(k=>!found.some(f=>f.services.includes(k)));
    return finish(found.length>1?'MULTIPLE':'EXISTING');
  }
  if(!prior?.hashes && choice?.choice!=='generate'){
    if(choice?.choice==='skip') prior={skip:signature};
    return finish(prior?.skip===signature?'SKIPPED':recommended.length?'ASK':'NONE');
  }
  const selected=choice?.choice==='generate'?(choice.services??recommended):prior.services;
  if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length||
      selected.some(n=>!['mysql','redis'].includes(n))) throw Error('invalid-dev-services');
  const services=result.services=Object.keys(catalog).filter(k=>selected.includes(k));
  const dir=path.join(root,'docker');
  const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
  if(stat && (!stat.isDirectory()||stat.isSymbolicLink())) return finish('UNSAFE');
  const current={};
  for(const file of [compose,'docker/.env.example','docker/README.md',ignore]){
    const target=path.join(root,file);
    const info=fs.lstatSync(target,{throwIfNoEntry:false});
    if(info && !info.isFile()) return finish('UNSAFE');
    if(info) current[file]=fs.readFileSync(target,'utf8');
    if(prior?.hashes ? !info||hash(current[file])!==prior.hashes[file] : info&&file!==ignore){
      result.conflict=file;
      return finish(prior?.hashes?'MODIFIED':'OCCUPIED');
    }
  }
  const content=render(services,catalog,current[ignore]??'');
  const hashes={};
  for(const [file,text] of Object.entries(content)){
    hashes[file]=hash(text);
    if(current[file]===undefined || hash(current[file])!==hashes[file]) result.changes.push(file);
  }
  result.validation=validate(content[compose],root);
  if(result.validation==='failed') return finish('INVALID');
  result.missing=recommended.filter(k=>!services.includes(k));
  if(!result.changes.length){
    if(choice?.choice==='generate'||choice?.choice==='skip') prior={...prior,signature};
    return finish(prior?.signature===signature?'READY':'REVIEW');
  }
  if(choice?.choice!=='generate') return finish('REVIEW');
  for(const file of result.changes) files[file]={text:content[file],before:current[file]};
  prior={hashes,services,signature};
  return finish('GENERATE');
}

