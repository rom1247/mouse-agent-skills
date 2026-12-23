import fs from 'node:fs';
import path from 'node:path';
import {git,hash,refuse} from './workspace.mjs';

// A filtered Surefire run is not a class index. Include untracked tests and all modules.
export function testClasses(root='.') {
  const list=git('-C',root,'ls-files','-z','--cached','--others','--exclude-standard','--',
    ':(glob)**/src/test/java/**/*.java').split('\0').filter(Boolean);
  const classes=new Map();
  for(const f of new Set(list)){
    const file=path.resolve(root,f);
    if(!fs.existsSync(file)) continue;
    if(fs.realpathSync(file)!==file||!fs.lstatSync(file).isFile()) refuse('linked-test');
    const src=fs.readFileSync(file,'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'');
    const pkg=src.match(/^\s*package\s+([\w$.]+)\s*;/m)?.[1];
    const name=path.basename(f,'.java');
    const entries=classes.get(name)??[];
    entries.push({file:f,name:pkg?pkg+'.'+name:name});
    classes.set(name,entries);
  }
  return classes;
}
export function resolveMethods(tests,classes=testClasses()){
  const seen=new Map();
  return tests.map(t=>{
    const [cls,method]=t.method.split('#'), [outer,...inner]=cls.split('$');
    const matches=(classes.get(outer.split('.').at(-1))??[]).filter(c=>!outer.includes('.')||c.name===outer);
    if(matches.length>1) refuse('ambiguous-test-class:'+outer);
    if(!matches.length&&!outer.includes('.')) refuse('missing-test-class:'+outer);
    const name=[matches[0]?.name??outer,...inner].join('$')+'#'+method;
    if(seen.has(name)&&seen.get(name)!==t.method) refuse('duplicate-test-alias');
    seen.set(name,t.method);
    return {...t,declared:t.method,method:name};
  });
}
export function methodDigest(tests){
  return hash(JSON.stringify(['java-method-v1',tests.map(t=>[t.declared,t.method,t.rows])]));
}
export function evidenceMethod(root,method,methods){
  if(!Array.isArray(methods)) return false;
  if(method.includes('.')) return methods.includes(method);
  try{
    const classes=testClasses(root);
    if(!classes.has(method.split('#')[0].split('$')[0])) return methods.includes(method);
    return methods.includes(resolveMethods([{method}],classes)[0].method);
  }catch{return false;}
}
