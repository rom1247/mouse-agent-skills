import fs from 'node:fs';

const template=fs.readFileSync(new URL('./redis.java.tpl',import.meta.url),'utf8').replaceAll('\r\n','\n').trimEnd();
const declaration=/(?:private\s+)?static\s+final\s+GenericContainer<\?>\s+REDIS\s*=\s*new\s+GenericContainer<>\(DockerImageName\.parse\("redis:7-alpine"\)\)\.withExposedPorts\(6379\);\s*static\s*\{\s*REDIS\.start\(\);\s*\}/;
const registration=/@DynamicPropertySource\s+static void registerRedisProperties\(DynamicPropertyRegistry registry\)\s*\{\s*registry\.add\("spring\.data\.redis\.host", REDIS::getHost\);\s*registry\.add\("spring\.data\.redis\.port", \(\) -> REDIS\.getMappedPort\(6379\)\);\s*registry\.add\("app\.redis\.key-prefix", \(\) -> "test:"\);\s*\}/;
export function redisBase(body){
  if(body.includes(template)) return {remaining:body.replace(template,''),template};
  if(!declaration.test(body)||!registration.test(body)) return null;
  return {remaining:body.replace(declaration,'').replace(registration,''),template};
}
export function incompatibleRedis(files){
  const unsafe=/RedisMessageListenerContainer|RedisScript|RedisClusterConfiguration|RedisSentinelConfiguration|\.flush(All|Db)\s*\(|\.subscribe\s*\(|@Scheduled\b|@EnableScheduling|@EnableCaching|spring\.data\.redis\.(url|cluster|sentinel|ssl|database)|\b(?:cluster|sentinel|url)\s*:\s*redis/i;
  return [...files].some(([file,text])=>{
    if (file==='test-environment.json') return false;
    if (unsafe.test(text)) return true;
    if (file.endsWith('.java')) return /\b(?:evalSha|eval|publish|pSubscribe)\s*\(|@Async\b|RedisStream|StreamMessageListenerContainer/.test(text);
    if (!/\.ya?ml$/.test(file)) return false;
    const parents=[];
    for(const line of text.split(/\r?\n/)){
      const match=/^(\s*)["']?([\w.-]+)["']?\s*:(.*)$/.exec(line);
      if(!match) continue;
      const depth=match[1].length;
      while(parents.length&&parents.at(-1).depth>=depth) parents.pop();
      parents.push({depth,key:match[2]});
      const key=parents.map(x=>x.key).join('.');
      if(/(?:^|\.)redis\.(url|cluster|sentinel|ssl|database)\b/i.test(key)||
        /(?:^|\.)redis$/i.test(key)&&match[3].includes('{')) return true;
    }
    return false;
  });
}
