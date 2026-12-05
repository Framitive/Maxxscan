function positive(env,key,fallback,max) {
  const value=env[key]===undefined?fallback:Number(env[key]);
  if(!Number.isSafeInteger(value)||value<1||value>max) throw Error("Invalid "+key);
  return value;
}
export function policy(env={}) {
  return {
    concurrency:positive(env,"MAX_CONCURRENT_SCANS",2,32),instances:positive(env,"MAX_CONTAINER_INSTANCES",2,32),
    daily:positive(env,"DAILY_SCAN_LIMIT",100,10000),lifetime:env.STAGING_SCAN_ENABLED==="on"?positive(env,"STAGING_TOTAL_SCAN_LIMIT",20,20):null,ip:positive(env,"PER_IP_RATE_LIMIT",5,1000),
    domain:positive(env,"PER_DOMAIN_RATE_LIMIT",10,1000),timeout:positive(env,"SCAN_TIMEOUT",60,180)*1000,
    bytes:positive(env,"MAX_RESPONSE_SIZE",524288,1048576),idle:positive(env,"IDLE_TIMEOUT",60,600)*1000,
    budget:positive(env,"ESTIMATED_COST_LIMIT",50,10000)*1000000,
    reserved:positive(env,"ESTIMATED_SCAN_MICRO_USD",20000,10000000),kill:env.EMERGENCY_KILL_SWITCH!=="off",
  };
}
export function ledger(sql,transaction) {
  sql.exec(`CREATE TABLE IF NOT EXISTS work(id TEXT PRIMARY KEY,token TEXT,url TEXT,stage TEXT,slot INTEGER,expires INTEGER);
    CREATE INDEX IF NOT EXISTS work_stage ON work(stage);
    CREATE TABLE IF NOT EXISTS quota(scope TEXT PRIMARY KEY,count INTEGER);
    CREATE TABLE IF NOT EXISTS spending(scope TEXT PRIMARY KEY,amount INTEGER)`);
  const columns=new Set([...sql.exec("PRAGMA table_info(work)")].map(field=>field.name));
  if(!columns.has("created_at"))sql.exec("ALTER TABLE work ADD COLUMN created_at INTEGER");
  if(!columns.has("requested_url"))sql.exec("ALTER TABLE work ADD COLUMN requested_url TEXT");
  if(!columns.has("completed_at"))sql.exec("ALTER TABLE work ADD COLUMN completed_at INTEGER");
  const row=(statement,...args)=>[...sql.exec(statement,...args)][0];
  return {
    get:id=>row("SELECT * FROM work WHERE id=?",id),
    running:()=>[...sql.exec("SELECT * FROM work WHERE stage='running'")],
    expired:now=>[...sql.exec("SELECT * FROM work WHERE expires<=?",now)],
    next:()=>row("SELECT min(expires) AS at FROM work")?.at,
    drop:id=>sql.exec("DELETE FROM work WHERE id=?",id),
    finish:(id,stage,expires,completed=null)=>sql.exec("UPDATE work SET stage=?,expires=?,completed_at=?,url='' WHERE id=? AND stage='running'",stage,expires,completed,id),
    admit(job,limits,now){
      if(limits.kill) return {error:"paused"};
      return transaction(()=>{
        const minute=String(Math.floor(now/60000)), day=new Date(now).toISOString().slice(0,10);
        const month=day.slice(0,7), keys=[["daily:"+day,limits.daily],["ip:"+minute+":"+job.ip,limits.ip],["domain:"+minute+":"+job.domain,limits.domain]];
        if(limits.lifetime)keys.push(["staging:total",limits.lifetime]);
        const slots=new Set([...sql.exec("SELECT slot FROM work WHERE stage='running'")].map(x=>x.slot));
        if(slots.size>=Math.min(limits.concurrency,limits.instances)) return {error:"overloaded"};
        let slot=0;
        while(slots.has(slot))slot++;
        const used=row("SELECT amount FROM spending WHERE scope=?",month)?.amount??0;
        if(used+limits.reserved>limits.budget) return {error:"budget_limit"};
        for(const [key,cap] of keys) if((row("SELECT count FROM quota WHERE scope=?",key)?.count??0)>=cap) return {error:"rate_limited"};
        for(const [key] of keys) sql.exec("INSERT INTO quota VALUES (?,1) ON CONFLICT(scope) DO UPDATE SET count=count+1",key);
        sql.exec("INSERT INTO spending VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET amount=amount+excluded.amount",month,limits.reserved);
        sql.exec("DELETE FROM quota WHERE (scope LIKE 'ip:%' AND scope<?) OR (scope LIKE 'domain:%' AND scope<?) OR (scope LIKE 'daily:%' AND scope<?)",
          "ip:"+minute,"domain:"+minute,"daily:"+day);
        sql.exec("DELETE FROM spending WHERE scope<?",month);
        sql.exec("INSERT INTO work(id,token,url,stage,slot,expires,created_at,requested_url) VALUES (?,?,?,'running',?,?,?,?)",
          job.id,job.token,job.url,slot,now+limits.timeout+5000,now,job.url);
        return {slot};
      });
    }
  };
}
export async function boundedPayload(response,limit) {
  if(!response.body || Number(response.headers.get("Content-Length"))>limit)throw Error("response_bound");
  const reader=response.body.getReader();
  const chunks=[];
  let n=0;
  try {
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      n+=value.length;
      if(n>limit){void reader.cancel().catch(()=>{});throw Error("response_bound");}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const result=new Uint8Array(n);
  let offset=0;
  for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(result));
}
