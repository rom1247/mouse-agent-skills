import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

const marker = 'test-environment.json';
import {redisBase,incompatibleRedis} from '../frameworks/spring-boot/redis.mjs';
const template = fs.readFileSync(new URL('../frameworks/spring-boot/mysql.java.tpl', import.meta.url),'utf8').trimEnd().replaceAll('\r\n','\n');
const hash = s => createHash('sha256').update(s.replaceAll('\r\n','\n')).digest('hex');
const providers = {
  mysql: /mysql-connector|jdbc:mysql:|MySQLContainer|mysql:\d/i,
  redis: /data-redis|lettuce-core|jedis|RedisContainer|redis:\s|redis:\d|spring\.(data\.)?redis/i,
  postgresql: /postgresql|postgres:\d/i,
  mongodb: /mongodb|mongo:\d/i,
  rabbitmq: /rabbitmq|starter-amqp/i,
  kafka: /kafka/i,
  elasticsearch: /elasticsearch/i
};
const original = /^\s*(?:private\s+)?static\s+final\s+MySQLContainer<\?>\s+MYSQL\s*=\s*new\s+MySQLContainer<>\(DockerImageName\.parse\("mysql:8"\)\);\s*static\s*\{\s*MYSQL\.start\(\);\s*\}\s*@DynamicPropertySource\s+static void registerDataSourceProperties\(DynamicPropertyRegistry registry\)\s*\{\s*registry\.add\("spring\.datasource\.url", MYSQL::getJdbcUrl\);\s*registry\.add\("spring\.datasource\.username", MYSQL::getUsername\);\s*registry\.add\("spring\.datasource\.password", MYSQL::getPassword\);\s*\}\s*$/;
const rootCall = 'DriverManager.getConnection(jdbcUrl, "root", jdbcPassword)';
const lockQuery = "SELECT COUNT(*) FROM information_schema.innodb_trx WHERE trx_state = 'LOCK WAIT'";
const lease = 'System.getenv("PIPELINE_DB_NAME")';

// Match only the known lock observer and timestamp fixture. Never grant PROCESS.
function adaptTest(source) {
  if (/MySQLContainer|GenericContainer|@Container\b|Flyway\.configure|@DynamicPropertySource|\bMYSQL\b|@ServiceConnection/.test(source)) return null;
  if (source.includes('/* lease-observer-v1 */')) {
    const rest=source.replaceAll('== null ? '+rootCall,'').replace(/\/\/.*|\/\*[\s\S]*?\*\//g,'');
    return /"root"|innodb_trx/.test(rest) || !rest.includes('PIPELINE_OBSERVER_PASSWORD') ||
      !rest.includes('t.PROCESSLIST_ID=') ? null : source;
  }
  let out = source;
  if (out.includes('Connection observer = '+rootCall)) {
    if (!out.includes(lockQuery) || !out.includes('Connection lockConnection = dataSource.getConnection()') ||
        !out.includes('void awaitLockWaits(Connection observer, int expected, String stage) throws Exception {') ||
        !out.includes('awaitLockWaits(observer,')) return null;
    out = out.replaceAll('Connection observer = '+rootCall,
      'Connection observer = /* lease-observer-v1 */ '+lease+' == null ? '+rootCall+
      ' : DriverManager.getConnection(jdbcUrl, System.getenv("PIPELINE_OBSERVER"), System.getenv("PIPELINE_OBSERVER_PASSWORD"))')
      .replaceAll('awaitLockWaits(observer,','awaitLockWaits(observer, lockConnection,')
      .replace('void awaitLockWaits(Connection observer, int expected, String stage) throws Exception {',
        'void awaitLockWaits(Connection observer, Connection holder, int expected, String stage) throws Exception {\n'+
        '        long holderId;\n        try (Statement stmt = holder.createStatement(); ResultSet row = stmt.executeQuery("SELECT CONNECTION_ID()")) {\n'+
        '            row.next();\n            holderId = row.getLong(1);\n        }')
      .replace('"'+lockQuery+'"','"SELECT COUNT(DISTINCT w.REQUESTING_THREAD_ID) FROM performance_schema.data_lock_waits w "\n'+
        '                         + "JOIN performance_schema.threads t ON t.THREAD_ID=w.BLOCKING_THREAD_ID "\n'+
        '                         + "JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID=w.REQUESTING_ENGINE_LOCK_ID AND l.ENGINE=w.ENGINE "\n'+
        '                         + "WHERE l.OBJECT_SCHEMA=DATABASE() AND t.PROCESSLIST_ID=" + holderId');
  }
  if (out.includes('Connection connection = '+rootCall) && out.includes('dataSource.getConnection()')) {
    out = out.replace(/Connection connection = DriverManager\.getConnection\(jdbcUrl, "root", jdbcPassword\)(?=;\s*PreparedStatement statement = connection\.prepareStatement\(\s*"UPDATE \w+ SET created_at = )/g,
      'Connection connection = '+lease+' == null ? '+rootCall+' : dataSource.getConnection()');
  }
  return /"root"|innodb_trx/.test(out.replaceAll('== null ? '+rootCall,'').replace(/\/\/.*|\/\*[\s\S]*?\*\//g,'')) ? null : out;
}

function save(file,data) {
  const tmp = file+'.'+randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,data,{flag:'wx'});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}

export function project(directory, op='detect') {
  const root = fs.realpathSync(directory);
  if (!fs.statSync(root).isDirectory()) throw Error('not-directory');
  const files = new Map();
  function collect(rel) {
    const file = path.join(root,rel);
    const stat = fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat) return;
    if (stat.isSymbolicLink() || fs.realpathSync(file)!==file) throw Error('unsafe-path');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) collect(rel+'/'+name);
    } else if (stat.isFile() && /(\.java|\.ya?ml|\.properties|\.gradle(\.kts)?|pom\.xml|test-environment\.json)$/.test(rel)) {
      files.set(rel,fs.readFileSync(file,'utf8'));
    }
  }
  const catalog=JSON.parse(fs.readFileSync(new URL('./images.json',import.meta.url),'utf8'));
  const compose=[];
  const development=new Set();
  for(const prefix of ['', 'docker/']){
    if(prefix){
      const dir=fs.lstatSync(path.join(root,'docker'),{throwIfNoEntry:false});
      if(!dir) continue;
      if(!dir.isDirectory() || dir.isSymbolicLink()){
        compose.push({file:prefix,unsafe:true,services:[],images:{}});
        continue;
      }
    }
    for(const filename of ['compose.yaml','compose.yml','docker-compose.yml','docker-compose.yaml']){
      const file=prefix+filename;
      const target=path.join(root,file);
      const stat=fs.lstatSync(target,{throwIfNoEntry:false});
      if(!stat) continue;
      let text;
      try {
        if(!stat.isFile() || fs.realpathSync(target)!==target) throw Error('unsafe-path');
        text=fs.readFileSync(target,'utf8');
      } catch {
        compose.push({file,unsafe:true,services:[],images:{}});
        continue;
      }
      const images={};
      const found=Object.keys(providers).filter(k=>providers[k].test(text));
      for(const k of found) development.add(k);
      // Only literal image names at service depth. Never expand variables or load env files.
      const block=/^services:[ \t]*\r?\n((?:[ \t]+[^\n]*\n?|\r?\n)*)/m.exec(text)?.[1]??'';
      if(!/^[ \t]*(?:image:.*[$&*{}]|[^#\n]*[&*]\w+)|^\s*(?:build|extends|include|<<):/m.test(text)){
        for(const [,name,tag] of block.matchAll(/^    image:\s*["']?(mysql|redis):([\w.-]+)["']?[ \t]*(?:#.*)?\r?$/gm)){
          images[name]=images[name]?'unknown':catalog[name].image===name+':'+tag?'match':'mismatch';
        }
      }
      compose.push({file,services:found,images,unknown:!Object.keys(images).length});
    }
  }
  for (const f of [marker,'pom.xml','build.gradle','build.gradle.kts','src/test/java','src/main/resources','src/test/resources']) collect(f);
  const pom = (files.get('pom.xml')||'').replace(/<!--[\s\S]*?-->/g,'');
  const build = pom?'maven':files.has('build.gradle')||files.has('build.gradle.kts')?'gradle':'unknown';
  const sources = [...files].filter(([f])=>f.endsWith('.java'));
  const evidence = {}, projectServices=[];
  for (const [name,pattern] of Object.entries(providers)) {
    const hits = [...files].filter(([f,v])=>f!==marker && pattern.test(f==='pom.xml'?pom:v)).map(([f])=>f);
    if(hits.some(f=>!f.startsWith('src/test/') && !/application-test[.-]/.test(f))) projectServices.push(name);
    const tests=hits.filter(f=>f.startsWith('src/test/') || /application-test[.-]/.test(f));
    if(tests.length) evidence[name]=tests;
  }
  const middleware={project:projectServices,development:[...new Set([...projectServices,...development])],
    testing:Object.keys(evidence),compose,catalog,
    projectOnly:projectServices.filter(k=>!evidence[k])};
  const result = {build,evidence,middleware,changes:[],excluded:[]};
  const stop = (status,reason)=>({...result,status,reason});
  const services=['mysql','redis'].filter(s=>evidence[s]);
  const adapter='spring-'+services.join('-')+'-v1';
  let prior;
  if (files.has(marker)) {
    try { prior=JSON.parse(files.get(marker).replace(/^\uFEFF/,'')); } catch { return stop('REVIEW_REQUIRED','invalid-marker'); }
    if (prior?.digest!==hash(JSON.stringify({...prior,digest:undefined})))
      return stop('REVIEW_REQUIRED','unmanaged-or-edited');
  }
  if(prior && prior.adapter!==adapter) return stop('REVIEW_REQUIRED','test-services-changed');
  if (!pom || !/spring-boot/.test(pom) || !services.length) return stop('UNSUPPORTED','requires-spring-maven');
  if (/<modules\b/.test(pom) || Object.keys(evidence).some(k=>!services.includes(k))) return stop('REVIEW_REQUIRED','multi-module-or-unknown-services');
  if (evidence.redis) {
    collect('src/main/java');
    if (incompatibleRedis(files)) return stop('REVIEW_REQUIRED','redis-needs-isolation-review');
  }
  const bases = sources.filter(([,v])=>v.includes('@SpringBootTest') && /MySQLContainer|GenericContainer/.test(v) && /abstract class \w+/.test(v));
  if (bases.length!==1) return stop('REVIEW_REQUIRED','unknown-test-base');
  const [base,raw] = bases[0];
  if (prior && (prior.base!==base || prior.baseHash!==hash(raw))) return stop('REVIEW_REQUIRED','base-drift');
  const match = /abstract class (\w+)\s*\{([\s\S]*)\}\s*$/.exec(raw);
  if (!match) return stop('REVIEW_REQUIRED','custom-base');
  const [,name,body] = match;
  const normalized=body.replaceAll('\r\n','\n');
  const redis=evidence.redis?redisBase(normalized):null;
  if(evidence.redis&&!redis) return stop('REVIEW_REQUIRED','redis-prefix-or-container');
  const remaining=redis?redis.remaining:normalized;
  const generated=[evidence.mysql&&template,redis?.template].filter(Boolean).join('\n\n');
  const managed = normalized.trim()===generated.trim();
  if (prior && !managed) return stop('REVIEW_REQUIRED','base-drift');
  if (!managed && /@ServiceConnection|@Container\b|@Testcontainers/.test(raw))
    return stop('REVIEW_REQUIRED','custom-lifecycle');
  if (!managed && (evidence.mysql?!original.test(remaining):remaining.trim())) return stop('REVIEW_REQUIRED','custom-base');
  if (sources.some(([f,v])=>f!==base && /\b(MYSQL|REDIS)\b/.test(v.replace(/\/\/.*|\/\*[\s\S]*?\*\//g,'')))) return stop('REVIEW_REQUIRED','shared-container-field');
  const edits = new Map();
  function stage(file,data) {
    const before=files.get(file);
    if (before?.includes('\r\n')) data=data.replace(/\r?\n/g,'\r\n');
    if (before!==data) edits.set(file,data);
  }
  if (!managed) stage(base,raw.replace(body,'\n'+generated+'\n'));
  const tests=[];
  for (const [file,source] of sources) {
    const cls=path.basename(file,'.java');
    if (!/^\w+$/.test(cls) || !new RegExp('\\bclass\\s+'+cls+'\\s+extends\\s+'+name+'\\b').test(source)) continue;
    const updated=!evidence.mysql&&source.includes(rootCall)?null:adaptTest(source);
    if (!updated || sources.filter(([f])=>path.basename(f)===cls+'.java').length!==1) {
      result.excluded.push(file);
      continue;
    }
    stage(file,updated);
    tests.push(cls);
  }
  if (!tests.length) return stop('REVIEW_REQUIRED','no-eligible-tests');
  const config={version:1,adapter,base,baseHash:hash(edits.get(base)??raw),services,integrationTests:tests.sort()};
  config.digest=hash(JSON.stringify(config));
  stage(marker,JSON.stringify(config,null,2)+'\n');
  result.integrationTests=tests;
  result.changes=[...edits.keys()];
  if (!edits.size) return {...result,status:'READY'};
  if (op!=='apply') return {...result,status:'AUTO_ADAPTABLE'};
  const written=[];
  try {
    for (const [f,data] of edits) {
      const file=path.join(root,f);
      if (fs.existsSync(file)?fs.readFileSync(file,'utf8')!==files.get(f):files.has(f)) throw Error('concurrent-edit');
      save(file,data);
      written.push(f);
    }
  } catch (error) {
    for (const f of written.reverse()) {
      const file=path.join(root,f);
      if (files.has(f)) save(file,files.get(f)); else fs.unlinkSync(file);
    }
    throw error;
  }
  return {...result,status:'READY',written};
}

if (import.meta.main) {
  const [op,dir='.']=process.argv.slice(2);
  try {
    if (!['detect','plan','apply','verify'].includes(op)) throw Error('usage');
    const result=project(dir,op);
    console.log(JSON.stringify(result));
    if (op==='verify' && result.status!=='READY') process.exitCode=1;
  } catch (error) {
    console.log(JSON.stringify({status:'REVIEW_REQUIRED',reason:error.code||error.message}));
    process.exitCode=1;
  }
}
