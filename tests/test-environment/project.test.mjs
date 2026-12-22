import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {project} from '../../skills/test-environment/scripts/project.mjs';
import {prepare} from '../../skills/openspec-pipeline/scripts/acceptance.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'env-project-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  function write(name,data){
    const f=path.join(root,name);
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,data);
    return f;
  }
  write('pom.xml','<project><artifactId>spring-boot-starter-test</artifactId></project>');
  const base=write('src/test/java/demo/Shared.java',[
    'package demo;', '@SpringBootTest','public abstract class Shared {',
    'static final MySQLContainer<?> MYSQL = new MySQLContainer<>(DockerImageName.parse("mysql:8"));',
    'static { MYSQL.start(); }','@DynamicPropertySource',
    'static void registerDataSourceProperties(DynamicPropertyRegistry registry) {',
    'registry.add("spring.datasource.url", MYSQL::getJdbcUrl);',
    'registry.add("spring.datasource.username", MYSQL::getUsername);',
    'registry.add("spring.datasource.password", MYSQL::getPassword);','}','}'
  ].join('\r\n'));
  write('src/test/java/demo/OrderIT.java','package demo; class OrderIT extends Shared {}');
  write('src/test/java/demo/UpgradeIT.java','package demo; class UpgradeIT extends Shared { MySQLContainer db; }');
  return {root,write,base};
}
test('detect, apply and verify an unrelated package without registering migrations',t=>{
  const {root,base,write}=fixture(t);
  assert.equal(project(root).status,'AUTO_ADAPTABLE');
  assert.equal(fs.existsSync(path.join(root,'test-environment.json')),false);
  assert.deepEqual(project(root,'apply').integrationTests,['OrderIT']);
  assert.deepEqual(project(root,'apply').changes,[]);
  assert.doesNotMatch(fs.readFileSync(base,'utf8'),/(?<!\r)\n/);
  write('src/test/java/demo/AccountIT.java','class AccountIT extends Shared {}');
  assert.deepEqual(project(root,'apply').integrationTests,['AccountIT','OrderIT']);
  fs.appendFileSync(base,'// local');
  assert.equal(project(root,'apply').reason,'base-drift');
});
test('mixed services, unsupported projects and unmanaged markers remain unchanged',t=>{
  const {root,write,base}=fixture(t);
  const before=fs.readFileSync(base);
  write('src/test/resources/application-test.yml','redis:\n  password: secret-value');
  const plan=project(root,'apply');
  assert.equal(plan.status,'REVIEW_REQUIRED');
  assert.ok(plan.evidence.redis);
  assert.ok(!JSON.stringify(plan).includes('secret-value'));
  assert.deepEqual(fs.readFileSync(base),before);
  write('pom.xml','<project/>');
  assert.equal(project(root).status,'UNSUPPORTED');
  const marker=write('test-environment.json','{}');
  assert.equal(project(root,'apply').reason,'unmanaged-or-edited');
  assert.equal(fs.readFileSync(marker,'utf8'),'{}');
});
test('custom lifecycle and external resources are refused',t=>{
  const {root,base}=fixture(t);
  fs.writeFileSync(base,fs.readFileSync(base,'utf8').replace('mysql:8','mysql:5.7'));
  assert.equal(project(root,'apply').reason,'custom-base');
  fs.symlinkSync(root,path.join(root,'src/test/resources'),'junction');
  assert.throws(()=>project(root,'apply'),/unsafe-path/);
});
test('bootstrap plan stays read-only and apply includes the adapter',t=>{
  const {root,write}=fixture(t);
  write('openspec/config.yaml','schema: spec-driven\n');
  const run=cmd=>JSON.parse(execFileSync(process.execPath,['skills/openspec-bootstrap/scripts/bootstrap.mjs',cmd,root,'--stack','java'],{encoding:'utf8'}));
  assert.equal(run('plan').testEnvironment.status,'AUTO_ADAPTABLE');
  assert.ok(run('apply').written.includes('test-environment.json'));
  assert.equal(run('plan').testEnvironment.status,'READY');
});
test('criteria supports relative roots but rejects linked specs',t=>{
  const {root,write}=fixture(t);
  write('change/tasks.md','task');
  write('change/specs/orders/spec.md','spec');
  const previous=process.cwd();
  process.chdir(root);
  try {
    const plan={review:'done',items:[]};
    assert.equal(prepare({},'change/',plan).digest.length,64);
    fs.renameSync('change/specs','other');
    fs.symlinkSync(path.join(root,'other'),'change/specs','junction');
    assert.throws(()=>prepare({},'change/',plan),/invalid-spec-path/);
  } finally { process.chdir(previous); }
});

test('Redis only, mixed services, unsafe consumers and missing prefix',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'redis-lease-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const mode of ['redis','mixed','consumer','noprefix','script','url']){
    const dir=path.join(root,mode);
    fs.cpSync('tests/fixtures/spring-lease',dir,{recursive:true});
    const file=path.join(dir,'src/test/java/demo/Base.java');
    const text=fs.readFileSync(file,'utf8');
    if(mode==='consumer') fs.appendFileSync(file,'\n@EnableScheduling class AsyncConfig {}');
    if(mode==='script') fs.appendFileSync(file,'\nclass Command { RedisScript command; }');
    if(mode==='url'){
      fs.mkdirSync(path.join(dir,'src/test/resources'));
      fs.writeFileSync(path.join(dir,'src/test/resources/application-test.yml'),'spring:\n  data:\n    redis:\n      url: ${REMOTE}');
    }
    if(mode==='noprefix') fs.writeFileSync(file,text.replace('app.redis.key-prefix','custom.key'));
    if(mode==='redis'){
      fs.writeFileSync(file,text.replace(/import .*MySQLContainer;/,'').replace(/static final MySQLContainer[\s\S]*?static final GenericContainer/,'static final GenericContainer'));
      fs.writeFileSync(path.join(dir,'pom.xml'),'<project>spring-boot-starter-data-redis</project>');
    }
    const plan=project(dir,'apply');
    if(!['redis','mixed'].includes(mode)){
      assert.equal(plan.status,'REVIEW_REQUIRED');
      assert.equal(fs.existsSync(path.join(dir,'test-environment.json')),false);
    }else{
      assert.equal(plan.status,'READY');
      assert.deepEqual(project(dir,'apply').changes,[]);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'test-environment.json'))).services,
        mode==='redis'?['redis']:['mysql','redis']);
    }
  }
});

test('development compose never invalidates a mysql lease',t=>{
  const {root,write}=fixture(t);
  const data='services:\n  redis:\n    image: redis:7-alpine\n  queue:\n    image: rabbitmq:3\n';
  write('compose.yml',data);
  assert.equal(project(root).status,'AUTO_ADAPTABLE');
  project(root,'apply');
  write('docker/docker-compose.yml','services:\n  db:\n    image: mysql:8.4\n');
  const r=project(root,'verify');
  assert.equal(r.status,'READY');
  assert.deepEqual(r.middleware.testing,['mysql']);
  assert.equal(r.middleware.compose.length,2);
  assert.equal(r.middleware.compose[1].images.mysql,'mismatch');
  assert.deepEqual(project(root,'apply').changes,[]);
});

test('distinguish changed test requirements from application-only evidence and marker edits',t=>{
  const {root,write}=fixture(t);
  project(root,'apply');
  write('src/main/resources/application.yml','spring.data.redis.host: localhost');
  const r=project(root);
  assert.equal(r.status,'READY');
  assert.deepEqual(r.middleware.project,['redis']);
  assert.deepEqual(r.middleware.testing,['mysql']);
  write('src/test/resources/application-test.yml','spring.data.redis.host: localhost');
  assert.equal(project(root).reason,'test-services-changed');
});

test('ignore symlinked development config without disabling the project adapter',t=>{
  const {root}=fixture(t);
  const other=fs.mkdtempSync(path.join(os.tmpdir(),'external-compose-'));
  t.after(()=>fs.rmSync(other,{recursive:true,force:true}));
  fs.writeFileSync(path.join(other,'compose.yml'),'services: {}');
  fs.symlinkSync(other,path.join(root,'docker'),'junction');
  const r=project(root);
  assert.equal(r.status,'AUTO_ADAPTABLE');
  assert.equal(r.middleware.compose[0].unsafe,true);
});
