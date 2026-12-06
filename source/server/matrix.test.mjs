import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApp } from './app.mjs'
import { defaultPrompt,generateImage,readConcurrency,readConfig } from './newapi.mjs'

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRuoAAAAASUVORK5CYII=',ref=`data:image/png;base64,${png}`
const sse=(...events)=>new Response(events.map(e=>`data: ${JSON.stringify(e)}\r\n\r\n`).join('')+'data: [DONE]\r\n\r\n',{headers:{'Content-Type':'text/event-stream'}})
const done={type:'response.completed',response:{output:[]}},item={type:'image_generation_call',result:png}
const success=()=>sse({type:'response.output_item.done',item},{...done,response:{output:[item]}})
const waitForSlot=gate=>Promise.race([gate.promise,new Promise((_,reject)=>AbortSignal.timeout(2500).addEventListener('abort',()=>reject(Error('并发槽未按时补位'))))])

const loginToken='offline-tests-only-not-a-deployment-token'
const endpoint='https://gateway.example.test/v1/responses'
async function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'draw-matrix-test-')),dist=join(directory,'web')
  mkdirSync(dist);writeFileSync(join(dist,'index.html'),'<title>test</title>')
  const calls=[];let env={},dispatch=success,instance,session
  const start=async()=>{instance=createApp({directory,dist,loginToken,config:()=>readConfig(env),concurrency:readConcurrency(env),generate:(input,media,cfg)=>generateImage(input,media,cfg,async(url,opts)=>{
    assert.equal(url,endpoint);assert.equal(opts.headers.Authorization,'Bearer unit-test-only');calls.push(JSON.parse(opts.body));return dispatch()
  })});instance.resume()
    const login=await instance.app.inject({method:'POST',url:'/api/login',payload:{token:loginToken}})
    assert.equal(login.statusCode,204,login.body);session=login.headers['set-cookie'].split(';')[0]
  };await start()
  t.after(async()=>{await instance.app.close();rmSync(directory,{recursive:true,force:true})})
  const call=(method,url,payload,headers)=>instance.app.inject({method,url,payload,headers:{cookie:session,...headers}})
  const get=async()=>(await call('GET','/api/state')).json()
  const idle=async()=>{const until=Date.now()+3000;do{const s=await get();if(!s.jobs.some(j=>j.status!=='failed'))return s;await new Promise(r=>setTimeout(r,5))}while(Date.now()<until);throw Error('queue did not settle')}
  const put=async(axis,id,data)=>{const r=await call('PUT',`/api/assets/${axis}/${id}`,data);assert.equal(r.statusCode,200,r.body);return r.json()}
  return {directory,calls,call,get,idle,put,token:(limit)=>{env={NEWAPI_RESPONSES_URL:endpoint,NEWAPI_API_KEY:'unit-test-only',...(limit!==undefined && {NEWAPI_MAX_CONCURRENCY:String(limit)})}},respond:fn=>{dispatch=fn},restart:async(prep)=>{await instance.app.close();prep?.();await start()},post:(pairs,missingOnly=false)=>call('POST','/api/jobs',{pairs,missingOnly})}
}

test('共享登录覆盖首页、接口和原图；反向代理同源登录，退出立即撤销会话',async t=>{
  const f=await fixture(t),visitor={cookie:'',host:'draw.example.test',origin:'https://draw.example.test'}
  const role=(await f.put('role',randomUUID(),{refs:[ref]})).roles[0]
  for(const [method,url] of [['GET','/api/state'],['POST','/api/jobs'],['GET',role.refs[0]],['HEAD',role.refs[0]],['GET','/api/jobs/1/context']]){
    const r=await f.call(method,url,undefined,visitor);assert.equal(r.statusCode,401,url);assert.match(r.headers['cache-control'],/no-store/)
  }
  assert.equal((await f.call('GET','/',undefined,visitor)).headers.location,'/login')
  assert.equal((await f.call('GET','/login',undefined,visitor)).statusCode,200)
  assert.equal((await f.call('POST','/api/login',{token:'invalid'},visitor)).statusCode,401)
  assert.equal((await f.call('POST','/api/login',{token:loginToken},{...visitor,origin:'https://other.example.test'})).statusCode,403)
  const signed=await f.call('POST','/api/login',{token:loginToken},visitor),set=signed.headers['set-cookie']
  assert.equal(signed.statusCode,204);for(const attr of ['HttpOnly','Secure','SameSite=Strict'])assert.ok(set.includes(attr))
  assert.ok(!set.includes(loginToken));const user={...visitor,cookie:set.split(';')[0]}
  const photo=await f.call('GET',role.refs[0],undefined,user)
  assert.deepEqual(photo.rawPayload,Buffer.from(png,'base64'))
  assert.equal(photo.headers['cache-control'],'private, max-age=604800, immutable')
  assert.equal(photo.headers.vary,'Cookie')
  const conditional={...user,'if-none-match':photo.headers.etag}
  const unchanged=await f.call('GET',role.refs[0],undefined,conditional)
  assert.equal(unchanged.statusCode,304);assert.equal(unchanged.headers['cache-control'],photo.headers['cache-control']);assert.equal(unchanged.headers.vary,'Cookie')
  assert.match((await f.call('GET','/api/state',undefined,user)).headers['cache-control'],/no-store/)
  const logout=await f.call('POST','/api/logout',undefined,user)
  assert.equal(logout.statusCode,204);assert.equal(logout.headers['clear-site-data'],'"cache"')
  const denied=await f.call('GET',role.refs[0],undefined,conditional)
  assert.equal(denied.statusCode,401);assert.match(denied.headers['cache-control'],/no-store/)
})

test('素材只入库；缺密钥、越源请求、无效批次不触发生成',async t=>{
  const f=await fixture(t),r=randomUUID(),a=randomUUID()
  await f.put('role',r,{name:'角色',refs:[ref]});await f.put('action',a,{prompt:'转身',refs:[]});const pair={roleId:r,actionId:a}
  assert.equal((await f.post([pair])).statusCode,503);assert.deepEqual((await f.get()).jobs,[]);f.token()
  assert.equal((await f.call('POST','/api/jobs',{pairs:[pair],missingOnly:false},{origin:'https://unrelated.example'})).statusCode,403)
  assert.equal((await f.post([pair,{roleId:'absent',actionId:a}])).statusCode,400)
  assert.equal((await f.call('GET','/.env')).statusCode,404);assert.equal(f.calls.length,0);assert.deepEqual((await f.get()).jobs,[])
})

test('手动批次以点击时素材为准；去重、补缺、追加、删除与重启',async t=>{
  const f=await fixture(t);f.token();const r=randomUUID(),r2=randomUUID(),a=randomUUID(),a2=randomUUID()
  await f.put('role',r,{name:'R',refs:[ref]});await f.put('role',r2,{name:'S',refs:[ref]})
  await f.put('action',a,{prompt:'挥手',refs:[ref]});await f.put('action',a2,{prompt:'坐下',refs:[]})
  const p={roleId:r,actionId:a},q={roleId:r,actionId:a2},v={roleId:r2,actionId:a}
  const gate=Promise.withResolvers();f.respond(async()=>{await gate.promise;return success()})
  try {
    const response=await f.post([p,q,p],true);assert.equal(response.statusCode,202);assert.equal(response.json().jobs.length,2)
    await f.post([q,p]);await f.put('action',a2,{prompt:'跳起',refs:[]})
  } finally {gate.resolve()}
  let state=await f.idle();assert.equal(state.pictures.length,2);assert.equal(f.calls.length,2)
  const first=f.calls.find(c=>c.input[0].content[0].text.startsWith('挥手\n')),second=f.calls.find(c=>c!==first);assert.equal(first.model,'gpt-5.6-sol');assert.deepEqual(first.tools,[{type:'image_generation',model:'gpt-image-2',output_format:'webp'}]);assert.deepEqual(first.tool_choice,{type:'image_generation'});assert.equal(first.stream,true)
  assert.deepEqual(first.input[0].content.map(c=>c.type),['input_text','input_image','input_text','input_image']);assert.equal(first.input[0].content[1].image_url,ref);assert.match(second.input[0].content[0].text,/^坐下\n本格未提供参考图/)
  await f.post([p,v],true);state=await f.idle();assert.equal(state.pictures.length,3);assert.equal(f.calls.length,3)
  await f.post([p]);state=await f.idle();const versions=state.pictures.filter(x=>x.roleId===r&&x.actionId===a);assert.equal(versions.length,2)
  await f.restart();state=await f.get();assert.equal(state.roles.length,2);assert.equal(state.actions[1].prompt,'跳起');assert.deepEqual(state.pictures.filter(x=>x.roleId===r&&x.actionId===a),versions)
  const image=await f.call('GET',versions[0].src)
  assert.deepEqual(image.rawPayload,Buffer.from(png,'base64'));assert.match(image.headers['cache-control'],/immutable/)
  const del=await f.call('DELETE',`/api/pictures/${versions[0].id}`);assert.equal(del.statusCode,200);assert.equal(existsSync(join(f.directory,'media',basename(versions[0].src))),false);assert.ok(del.json().pictures.some(x=>x.id===versions[1].id));assert.ok(!(await f.get()).pictures.some(x=>x.id===versions[0].id))
  const missing=await f.call('GET',versions[0].src,undefined,{'if-none-match':image.headers.etag})
  assert.equal(missing.statusCode,404);assert.match(missing.headers['cache-control'],/no-store/)
  assert.equal(JSON.stringify(await f.get()).includes('unit-test-only'),false)
})

test('上游鉴权失败、提前断流、图片无效时不写入成图也不自动重试',async t=>{
  const f=await fixture(t);f.token();const r=randomUUID(),a=randomUUID();await f.put('role',r,{name:'R',refs:[ref]});await f.put('action',a,{refs:[ref]})
  let count=0;for(const [reply,why] of [[()=>new Response('private upstream body',{status:401}),/401/],[()=>sse({type:'response.output_item.done',item}),/未返回完整图片/],[()=>sse({type:'response.failed'}),/生成失败/],[()=>sse({...done,response:{output:[{...item,result:'bm90IGltYWdl'}]}}),/不是可识别/]]){
    f.respond(reply);await f.post([{roleId:r,actionId:a}]);const s=await f.idle();assert.equal(f.calls.length,++count);assert.deepEqual(s.pictures,[]);assert.match(s.jobs[0].error,why);assert.equal(s.jobs[0].status,'failed')
  }
})

test('重启只发送未执行的已提交任务，运行中断的组合不重发',async t=>{
  const f=await fixture(t);f.token();const r=randomUUID(),a=randomUUID(),b=randomUUID();const saved=await f.put('role',r,{name:'R',refs:[ref]});for(const id of [a,b])await f.put('action',id,{prompt:'站立',refs:[]})
  await f.restart(()=>{const db=new DatabaseSync(join(f.directory,'matrix.sqlite'));const ins=db.prepare('INSERT INTO jobs(roleId,actionId,status,input) VALUES(?,?,?,?)');const input=JSON.stringify({role:saved.roles[0],action:{prompt:'站立',refs:[]}});ins.run(r,a,'running',input);ins.run(r,b,'queued',input);db.close()})
  const s=await f.idle();assert.equal(s.pictures[0].actionId,b);assert.equal(s.jobs[0].actionId,a);assert.match(s.jobs[0].error,/中断/);assert.equal(f.calls.length,1)
  const legacy=(await f.call('GET',`/api/jobs/${s.jobs[0].id}/context`)).json()
  assert.equal(legacy.exact,false);assert.equal(legacy.model,undefined);assert.deepEqual(legacy.content.map(p=>p.text??p.image_url),['角色图',saved.roles[0].refs[0],'站立'])
})

for(const limit of [4,2])test(`并行上限 ${limit}：饱和时排队，释放一个槽后仅补一个，排队中的提示词不变`,async t=>{
  const f=await fixture(t);f.token(limit===4?undefined:limit);await f.restart()
  assert.equal((await f.get()).concurrency,limit)
  const roleId=randomUUID(),pairs=[]
  await f.put('role',roleId,{name:'角色',refs:[ref]})
  for(let i=0;i<limit+2;i++){const actionId=randomUUID();await f.put('action',actionId,i%2?{refs:[ref]}:{prompt:`表情${i}`,refs:[]});pairs.push({roleId,actionId})}
  const gates=[],entered=Array.from({length:pairs.length},()=>Promise.withResolvers())
  let active=0,peak=0,releaseAll=false
  f.respond(async()=>{const gate=Promise.withResolvers(),i=gates.length;gates.push(gate);peak=Math.max(peak,++active);entered[i]?.resolve();if(!releaseAll)await gate.promise;active--;return success()})
  try {
    const s=(await f.post(pairs)).json();assert.equal(s.jobs.filter(j=>j.status==='running').length,limit);assert.equal(s.jobs.filter(j=>j.status==='queued').length,2)
    await waitForSlot(entered[limit-1])
    assert.equal(gates.length,limit)
    assert.equal((await f.call('PUT','/api/prompt',{instruction:'  '})).statusCode,400)
    assert.equal((await f.call('PUT','/api/prompt',{instruction:'按新的绘制要求'})).statusCode,200)
    gates[0].resolve();await waitForSlot(entered[limit])
    const next=await f.get();assert.equal(next.jobs.filter(j=>j.status==='queued').length,1);assert.equal(next.jobs.filter(j=>j.status==='running').length,limit)
  } finally {releaseAll=true;for(const g of gates)g.resolve()}
  const s=await f.idle();assert.equal(peak,limit);assert.equal(s.pictures.length,pairs.length);assert.equal(s.recent.length,pairs.length)
  for(const call of f.calls){
    const content=call.input[0].content
    if(content.some(p=>p.text==='以下是参考图：'))assert.ok(content[0].text.startsWith(defaultPrompt+'\n'))
    else assert.match(content[0].text,/^表情\d+\n/)
  }
  await f.restart();assert.equal((await f.get()).instruction,'按新的绘制要求');await f.post([pairs[1]]);await f.idle();assert.match(f.calls.at(-1).input[0].content[0].text,/^按新的绘制要求\n/)
})

test('并行上限只能是正整数',()=>{
  for(const v of ['','0','-1','1.5','NaN','9007199254740992'])assert.throws(()=>readConcurrency({NEWAPI_MAX_CONCURRENCY:v}),/正整数/)
})

test('队列详情绑定当次输入：等待、失败、完成及重启后仍可核对请求原文、图片顺序和模型',async t=>{
  const f=await fixture(t);f.token(1);await f.restart()
  const r=randomUUID(),a=randomUUID(),b=randomUUID(),pairs=[a,b].map(actionId=>({roleId:r,actionId}))
  const role=(await f.put('role',r,{name:'甲',refs:[ref]})).roles[0]
  await f.put('action',a,{prompt:'微笑',refs:[]});const refs=(await f.put('action',b,{prompt:'转身',refs:[ref,ref]})).actions[1].refs
  await f.call('PUT','/api/prompt',{instruction:'保留笔触'})
  const gate=Promise.withResolvers();let n=0
  f.respond(async()=>{if(n++===0){await gate.promise;return new Response('',{status:429})}return success()})
  const ctx=async id=>(await f.call('GET',`/api/jobs/${id}/context`)).json()
  let first,second,waiting
  try {
    const s=(await f.post(pairs)).json();[first,second]=s.jobs
    assert.equal(first.status,'running');assert.equal(second.status,'queued')
    waiting=await ctx(second.id);assert.equal(waiting.exact,true);assert.equal(waiting.model,undefined)
    assert.deepEqual(waiting.content.map(p=>p.text??p.image_url),['转身\n以下是角色图：',...role.refs,'以下是参考图：',...refs])
    await f.put('action',b,{prompt:'新动作',refs:[]});await f.call('PUT','/api/prompt',{instruction:'新要求'})
  }finally{gate.resolve()}
  await f.idle();await f.restart()
  const failed=await ctx(first.id),finished=await ctx(second.id)
  assert.deepEqual(failed.content.filter(p=>p.type==='input_text'),f.calls[0].input[0].content.filter(p=>p.type==='input_text'))
  assert.deepEqual(finished.content,waiting.content);assert.equal(finished.model,f.calls[1].model);assert.equal(finished.toolModel,f.calls[1].tools[0].model)
  const outbound=await Promise.all(finished.content.map(async p=>p.type==='input_text'?p:{type:p.type,image_url:'data:image/png;base64,'+(await f.call('GET',p.image_url)).rawPayload.toString('base64')}))
  assert.deepEqual(outbound,f.calls[1].input[0].content);assert.doesNotMatch(JSON.stringify(finished),/unit-test-only|data:image/)
  assert.equal((await f.call('GET','/api/jobs/9999999/context')).statusCode,404)
})

test('角色与动作可不命名、改名和清空；清除动作覆盖后使用当次整表提示词',async t=>{
  const f=await fixture(t);f.token()
  const r=randomUUID(),a=randomUUID(),pairs=[{roleId:r,actionId:a}]
  const role=(await f.put('role',r,{refs:[ref]})).roles[0],action=(await f.put('action',a,{prompt:'画水彩',refs:[ref]})).actions[0]
  assert.equal(role.name,undefined);assert.equal(action.name,undefined)
  await f.put('role',r,{name:'甲',refs:role.refs});await f.put('action',a,{name:'侧脸',prompt:'画水彩',refs:action.refs})
  await f.call('PUT','/api/prompt',{instruction:'画素描'});await f.post(pairs);await f.idle()
  const original=f.calls[0].input[0].content;assert.match(original[0].text,/^画水彩\n/);assert.doesNotMatch(JSON.stringify(original),/画素描/)
  const saved=await f.put('action',a,{name:'',prompt:'  ',refs:action.refs})
  assert.equal(saved.roles[0].name,'甲');assert.equal(saved.actions[0].name,undefined);assert.equal(saved.pictures.length,1);assert.deepEqual(saved.actions[0].refs,action.refs)
  await f.post(pairs);await f.idle();assert.match(f.calls[1].input[0].content[0].text,/^画素描\n/)
  assert.equal((await f.call('PUT',`/api/assets/role/${r}`,{name:'只有名',refs:[]})).statusCode,400)
  assert.equal((await f.call('PUT',`/api/assets/action/${a}`,{name:'只有名',prompt:'  ',refs:[]})).statusCode,400)
})
