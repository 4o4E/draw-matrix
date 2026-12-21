import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createApp } from './app.mjs'
import { defaultPrompt,generateImage,readConcurrency,readConfig } from './newapi.mjs'
import {readVideoConfig,videoProfile} from './seedance.mjs'
import {probe,mp4Of,previewGif} from './video-media.mjs'
const {DatabaseSync}=process.getBuiltinModule('node:sqlite')

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRuoAAAAASUVORK5CYII=',ref=`data:image/png;base64,${png}`
const sse=(...events)=>new Response(events.map(e=>`data: ${JSON.stringify(e)}\r\n\r\n`).join('')+'data: [DONE]\r\n\r\n',{headers:{'Content-Type':'text/event-stream'}})
const done={type:'response.completed',response:{output:[]}},item={type:'image_generation_call',result:png}
const success=()=>sse({type:'response.output_item.done',item},{...done,response:{output:[item]}})
const waitForSlot=gate=>Promise.race([gate.promise,new Promise((_,reject)=>AbortSignal.timeout(2500).addEventListener('abort',()=>reject(Error('并发槽未按时补位'))))])

const loginToken='offline-tests-only-not-a-deployment-token'
const endpoint='https://gateway.example.test/v1/responses'
async function fixture(t,{videoEnv={},videoRequest,retryDelayMs=10,logStream}={}) {
  const directory=mkdtempSync(join(tmpdir(),'draw-matrix-test-')),dist=join(directory,'web')
  mkdirSync(dist);writeFileSync(join(dist,'index.html'),'<title>test</title>')
  const calls=[];let env={},dispatch=success,instance,session
  const start=async(token=loginToken)=>{instance=createApp({directory,dist,logStream,loginToken:token,getVideoProfile:()=>videoProfile(videoEnv),config:kind=>kind==='video'?readVideoConfig(videoEnv):readConfig(env),videoRequest,videoPollMs:10,retryDelayMs,concurrency:readConcurrency(env),generate:(input,media,cfg)=>generateImage(input,media,cfg,async(url,opts)=>{
    assert.equal(url,endpoint);assert.equal(opts.headers.Authorization,'Bearer unit-test-only');calls.push(JSON.parse(opts.body));return dispatch(opts)
  })});instance.resume()
    const login=await instance.app.inject({method:'POST',url:'/api/login',payload:{token}})
    assert.equal(login.statusCode,204,login.body);session=login.headers['set-cookie'].split(';')[0]
  };await start()
  t.after(async()=>{await instance.app.close();rmSync(directory,{recursive:true,force:true})})
  const call=(method,url,payload,headers)=>instance.app.inject({method,url,payload,headers:{cookie:session,...headers}})
  const get=async()=>(await call('GET','/api/state')).json()
  const idle=async()=>{const until=Date.now()+3000;do{const s=await get();if(!s.jobs.some(j=>j.status!=='failed'))return s;await new Promise(r=>setTimeout(r,5))}while(Date.now()<until);throw Error('queue did not settle')}
  const put=async(axis,id,data)=>{const r=await call('PUT',`/api/assets/${axis}/${id}`,data);assert.equal(r.statusCode,200,r.body);return r.json()}
  return {directory,calls,call,get,idle,put,token:(limit)=>{env={NEWAPI_RESPONSES_URL:endpoint,NEWAPI_API_KEY:'unit-test-only',...(limit!==undefined && {NEWAPI_MAX_CONCURRENCY:String(limit)})}},bounds:(width,height)=>Object.assign(env,{NEWAPI_INPUT_MAX_WIDTH:width,NEWAPI_INPUT_MAX_HEIGHT:height}),respond:fn=>{dispatch=fn},restart:async(prep,token)=>{await instance.app.close();prep?.();await start(token)},post:(pairs,missingOnly=false)=>call('POST','/api/jobs',{pairs,missingOnly})}
}

test('健康检查静默；鉴权、缺图、解析及限流失败可按请求号查到且不泄露输入',async t=>{
  const lines=[],f=await fixture(t,{logStream:{write:line=>lines.push(JSON.parse(line))}})
  const secret='sentinel-private-input'
  assert.equal((await f.call('GET','/api/health')).statusCode,200);assert.deepEqual(lines,[])
  for(const [status,method,url,payload,headers] of [
    [401,'GET','/api/state',undefined,{cookie:''}],
    [403,'POST','/api/jobs',{}, {origin:'https://cross-site.example'}],
    [404,'GET','/media/missing?token='+secret],
    [400,'POST','/api/jobs','{'+secret,{'content-type':'application/json'}],
    [413,'POST','/api/login',{token:secret.repeat(300)}],
    ...Array.from({length:10},(_,i)=>[i<8?401:429,'POST','/api/login',{token:secret}])
  ]){
    const before=lines.length,response=await f.call(method,url,payload,headers)
    assert.equal(response.statusCode,status);assert.equal(lines.length,before+1)
    const line=lines.at(-1);assert.equal(line.msg,'request.failed');assert.equal(line.statusCode,status);assert.ok(line.reason)
    assert.equal(line.reqId,response.json().reqId);assert.equal(line.reqId,response.headers['x-request-id'])
    if(status===404)assert.equal(line.route,'/media/*')
    if(status===413)assert.match(response.json().error,/4 KiB/)
  }
  assert.doesNotMatch(JSON.stringify(lines),new RegExp(`${secret}|${loginToken}`))
})

test('共享 Token 保护首页、接口和原图；重启复用缓存，退出仅清除本机，更换 Token 拒绝旧凭据',async t=>{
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
  await f.restart()
  const home=await f.call('GET','/',undefined,user);assert.equal(home.statusCode,200)
  assert.equal(home.headers['set-cookie'].split(';')[0],user.cookie)
  assert.equal((await f.call('GET',role.refs[0],undefined,conditional)).statusCode,304)
  const again=await f.call('POST','/api/login',{token:loginToken},visitor)
  assert.equal(again.headers['set-cookie'].split(';')[0],user.cookie)
  assert.match((await f.call('GET','/api/state',undefined,user)).headers['cache-control'],/no-store/)
  const logout=await f.call('POST','/api/logout',undefined,user)
  assert.equal(logout.statusCode,204);assert.equal(logout.headers['clear-site-data'],'"cache"')
  assert.match(logout.headers['set-cookie'],/Max-Age=0/);assert.equal((await f.call('GET',role.refs[0],undefined,{...conditional,cookie:logout.headers['set-cookie'].split(';')[0]})).statusCode,401)
  assert.equal((await f.call('GET','/api/state',undefined,user)).statusCode,200)
  await f.restart(undefined,'rotated-token-for-offline-tests-only')
  assert.equal((await f.call('POST','/api/login',{token:loginToken},visitor)).statusCode,401)
  const denied=await f.call('GET',role.refs[0],undefined,conditional)
  assert.equal(denied.statusCode,401);assert.match(denied.headers['cache-control'],/no-store/)
  assert.equal((await f.call('GET',role.refs[0])).statusCode,200)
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

test('缺图诊断把上游响应与流结束情况带到任务和日志，不回显输入或图片',async t=>{
  const lines=[],f=await fixture(t,{logStream:{write:line=>lines.push(JSON.parse(line))}});f.token()
  const roleId=randomUUID(),actionId=randomUUID(),prompt='仅用于本次请求的私有文字'
  await f.put('role',roleId,{refs:[ref]});await f.put('action',actionId,{refs:[],prompt})
  const headers={'x-request-id':'req-trace'},start={type:'response.created',response:{id:'resp-trace',status:'in_progress'}}
  const refused={type:'message',content:[{type:'refusal',refusal:`请重新选择参考图 ${prompt} https://files.example/signed?secret=abc Bearer unit-test-only ${ref}`}]}
  const cases=[
    [()=>Response.json({id:'resp-trace',status:'completed',output:[refused]},{headers}),[/已完成，但没有图片/,/HTTP 200 application\/json/,/resp-trace/,/req-trace/,/输出类型=message/,/拒绝原因：请重新选择参考图/]],
    [()=>sse(start,{type:'response.output_item.done',item}),[/未收到 response.completed/,/resp-trace/,/最后事件=response.output_item.done/,/\[DONE\]=有/,/输出类型=image_generation_call/,/图片结果=已收到/]],
    [()=>sse(start,{type:'response.output_text.delta',delta:prompt.slice(0,6)},{type:'response.output_text.delta',delta:' unit-test-on'}),[/未收到 response.completed/,/最后事件=response.output_text.delta/,/SSE 事件数=3/]],
    [()=>sse(start,{type:'response.output_text.done',text:`工具没有输出图片 ${prompt} ${ref}`}),[/返回文字：工具没有输出图片/,/未收到 response.completed/]],
    [()=>sse(start,{type:'response.refusal.delta',delta:prompt.slice(0,6)}),[/未收到 response.completed/,/最后事件=response.refusal.delta/]],
    [()=>sse(start,{type:'response.output_item.added',item:{type:'message',content:[{type:'refusal',refusal:prompt.slice(0,6)}]}}),[/输出类型=message/,/最后事件=response.output_item.added/]],
    [()=>Response.json({status:'completed',output:[{type:'message',role:'user',content:[{type:'output_text',text:'private-upstream'}]}]},{headers:{'x-oneapi-request-id':'unit-test-only',...headers}}),[/已完成，但没有图片/,/req-trace/]],
    [()=>sse({type:'response.completed',response:{status:'completed',output:[{type:'image_generation_call',status:'failed',error:{code:'tool_busy',message:'renderer unavailable'},result:''}]}}),[/已完成，但没有图片/,/图片状态=failed/,/图片结果=无/,/tool_busy/,/renderer unavailable/]],
    [()=>Response.json({choices:[{message:{content:'private-upstream'}}]}),[/响应结构=choices/,/响应状态不是 completed/]],
    [()=>{let sent=false;return new Response(new ReadableStream({pull(c){if(sent)c.error(Object.assign(new Error('private-upstream'),{code:'ECONNRESET'}));else{sent=true;c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(start)}\n\n`))}}}),{headers:{'content-type':'text/event-stream',...headers}})},[/读取响应中断/,/ECONNRESET/,/req-trace/,/resp-trace/]],
    [()=>new Response('data: '+JSON.stringify(start)+'\n\ndata: {private-upstream\n\n',{headers:{'Content-Type':'text/event-stream',...headers}}),[/SSE 事件数据不是有效 JSON/,/resp-trace/,/req-trace/]],
    [()=>new Response('<html>private-upstream</html>',{headers:{'Content-Type':'text/html',...headers}}),[/响应体不是有效 JSON/,/HTTP 200 text\/html/,/req-trace/]],
    [()=>Response.json({status:'completed',output:[{...item,result:'bm90IGltYWdl'}]}),[/不是可识别的图片/,/解码后 9 字节/]],
    [()=>new Response(null,{status:204,headers}),[/空响应体/,/HTTP 204/,/req-trace/]]
  ]
  for(const [reply,patterns] of cases){
    f.respond(reply);await f.post([{roleId,actionId}]);const state=await f.idle(),job=state.jobs[0],log=lines.at(-1)
    assert.deepEqual(state.pictures,[]);assert.equal(log.msg,'generation.failed');assert.equal(log.jobId,job.id);assert.equal(log.reason,job.error)
    for(const pattern of patterns)assert.match(job.error,pattern)
    assert.doesNotMatch(job.error,/仅用于本次|signed|files\.example|unit-test-on|private-upstream|data:image|iVBOR|bm90IGlt/)
  }
  assert.equal(f.calls.length,cases.length)
  f.respond(()=>Response.json({status:'completed',output:[item]}));await f.post([{roleId,actionId}]);assert.equal((await f.idle()).pictures.length,1)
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

test('共享排序迁移、跨设备冲突与导出：移动不改变身份，新素材追加',async t=>{
  const f=await fixture(t);f.token()
  const [r,s,a,b,c]=Array.from({length:5},()=>randomUUID())
  for(const id of [r,s])await f.put('role',id,{refs:[ref]})
  for(const id of [a,b])await f.put('action',id,{prompt:'x',refs:[],tags:['同组']})
  await f.restart(()=>{const db=new DatabaseSync(join(f.directory,'matrix.sqlite'));db.exec('DROP INDEX asset_order; ALTER TABLE assets DROP COLUMN position');db.close()})
  const order=(axis,original,ids)=>f.call('PUT',`/api/order/${axis}`,{original,ids})
  assert.deepEqual((await f.get()).actions.map(x=>x.id),[a,b])
  assert.equal((await order('action',[a,b],[b,b])).statusCode,400)
  assert.equal((await order('action',[a,b],[b,a])).statusCode,200)
  assert.equal((await order('action',[a,b],[a,b])).statusCode,409)
  assert.equal((await order('role',[r,s],[s,r])).statusCode,200)
  await f.put('action',c,{prompt:'新',refs:[]});await f.restart()
  const state=await f.get();assert.deepEqual(state.roles.map(x=>x.id),[s,r]);assert.deepEqual(state.actions.map(x=>[x.id,x.ordinal]),[[b,2],[a,1],[c,3]])
  assert.deepEqual(state.jobs,[])
  await f.post([a,b].map(actionId=>({roleId:r,actionId})));await f.idle()
  const zip=await f.call('GET',`/api/roles/${r}/export.zip?tag=${encodeURIComponent('同组')}`)
  const names=zip.rawPayload.toString();assert.match(names,/0001-动作 2\/001\.png/);assert.match(names,/0002-动作 1\/001\.png/)
})

test('动作 GIF 转换不与排序冲突，但不能覆盖转换期间其他设备修改的素材和标签',async t=>{
  const f=await fixture(t),id=randomUUID(),other=randomUUID(),path=`/api/assets/action/${id}`
  const initial={name:'原名',prompt:'文字',refs:[],tags:['原标签']}
  await f.put('action',id,initial);await f.put('action',other,{prompt:'另一个动作',refs:[]})
  // 在原 GIF 已写入、异步转码尚未提交时，从另一客户端操作同一动作。
  async function overlap(edit){
    const staged=Promise.withResolvers(),watcher=watch(join(f.directory,'media'),(_event,name)=>{if(name?.endsWith('.gif'))staged.resolve()})
    try{
      const pending=f.call('PUT',path,{...initial,refs:[motionRef]})
      await Promise.race([waitForSlot(staged),pending.then(()=>{throw Error('未在转码期间执行第二个请求')})])
      watcher.close()
      const otherResponse=await edit();assert.equal(otherResponse.statusCode,200,otherResponse.body)
      return await pending
    }finally{watcher.close()}
  }
  const order=await overlap(()=>f.call('PUT','/api/order/action',{original:[id,other],ids:[other,id]}))
  assert.equal(order.statusCode,200,order.body)
  const actions=order.json().actions;assert.deepEqual(actions.map(a=>a.id),[other,id]);assert.match(actions[1].refs[0],/\.gif$/)
  const current={...initial,refs:actions[1].refs}
  assert.equal((await overlap(()=>f.call('PUT',path,{...current,tags:['新标签']}))).statusCode,409)
  assert.deepEqual((await f.get()).actions[1].tags,['新标签'])
  assert.equal((await overlap(()=>f.call('PUT',path,{...current,name:'新名',tags:['新标签']}))).statusCode,409)
  const saved=(await f.get()).actions[1];assert.equal(saved.name,'新名');assert.deepEqual(saved.refs,current.refs)
})

test('同格调整按顺序执行；按编号取消只影响该版本，取消后迟到的图片不入库',async t=>{
  const f=await fixture(t);f.token()
  const roleId=randomUUID(),actionId=randomUUID(),b=randomUUID(),p={roleId,actionId}
  await f.put('role',roleId,{refs:[ref]});for(const id of [actionId,b])await f.put('action',id,{prompt:'最初',refs:[]})
  const started=Promise.withResolvers(),late=Promise.withResolvers();let firstSignal
  f.respond(async opts=>{if(!firstSignal){firstSignal=opts.signal;started.resolve();await late.promise}return success()})
  const variant=(id,text)=>({...p,variantOf:id,template:text,images:[]}),cancel=id=>f.call('POST',`/api/jobs/${id}/cancel`)
  try{
    const first=(await f.post([p])).json().jobs[0].id;await waitForSlot(started)
    const second=(await f.post([variant(first,'版本二')])).json().jobs.at(-1).id
    const third=(await f.post([variant(first,'版本三')])).json().jobs.at(-1).id
    await f.post([p]);assert.deepEqual((await f.get()).jobs.map(j=>j.status),['running','queued','queued']);assert.equal(f.calls.length,1)
    assert.equal((await f.post([{...variant(first,'错误'),actionId:b}])).statusCode,400)
    await f.post([{roleId,actionId:b}])
    assert.equal((await cancel(second)).statusCode,200)
    assert.equal((await cancel(first)).statusCode,200);assert.equal(firstSignal.aborted,true);late.resolve()
    const state=await f.idle();assert.deepEqual(state.pictures.map(x=>x.actionId).sort(),[actionId,b].sort())
    assert.deepEqual(state.recent.filter(j=>j.actionId===actionId).map(j=>[j.id,j.status]),[[third,'done'],[second,'cancelled'],[first,'cancelled']])
    assert.equal(f.calls.length,3);assert.equal(f.calls.some(call=>call.input[0].content[0].text==='版本二'),false)
    assert.equal((await cancel(third)).statusCode,409)
    const ctx=(await f.call('GET',`/api/jobs/${third}/context`)).json();assert.equal(ctx.variantOf,first);assert.equal(ctx.content[0].text,'版本三')
    await f.post([variant(third,'在编辑期间原任务完成')]);assert.equal((await f.idle()).pictures.length,3)
    await f.restart();assert.equal((await f.get()).recent.find(j=>j.id===first).status,'cancelled');assert.equal(f.calls.length,4)
  }finally{late.resolve()}
})

test('取消运行中的方舟任务只中止本地轮询，重启不恢复该任务',async t=>{
  const polled=Promise.withResolvers();let submissions=0
  const videoEnv={SEEDANCE_API_KEY:'offline',SEEDANCE_MODEL:'ep-test'}
  const f=await fixture(t,{videoEnv,videoRequest:async(url,init)=>{
    if(url.endsWith('/files'))return Response.json({download_url:'https://test.invalid/ref'})
    if(init.method==='POST'){submissions++;return Response.json({id:'cgt-original'})}
    polled.resolve();return Response.json({status:'running'})
  }})
  const roleId=randomUUID(),actionId=randomUUID();await f.put('role',roleId,{refs:[ref]});await f.put('action',actionId,{refs:[motionRef]})
  const id=(await f.post([{roleId,actionId}])).json().jobs[0].id;await waitForSlot(polled)
  await f.call('POST',`/api/jobs/${id}/cancel`);assert.equal((await f.idle()).recent[0].status,'cancelled')
  await f.restart();assert.deepEqual((await f.get()).pictures,[]);assert.deepEqual((await f.get()).jobs,[]);assert.equal(submissions,1)
  const ctx=(await f.call('GET',`/api/jobs/${id}/context`)).json();assert.equal(ctx.remoteId,'cgt-original');assert.equal(ctx.resumable,false)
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

test('参考图以后端实际内容保存：错误、空白或通用 MIME 不改变图片和后缀',async t=>{
  const f=await fixture(t)
  for(const [axis,group] of [['role','roles'],['action','actions'],['style','styles']]){
    const refs=['image/jpeg','','application/octet-stream','text/plain'].map(type=>`data:${type};base64,${png}`)
    const saved=await f.put(axis,randomUUID(),{name:'样例',refs})
    for(const src of saved[group][0].refs){
      assert.match(src,/\.png$/);const image=await f.call('GET',src)
      assert.equal(image.headers['content-type'],'image/png');assert.deepEqual(image.rawPayload,Buffer.from(png,'base64'))
    }
    assert.deepEqual(saved.jobs,[])
  }
  const url=`/api/assets/role/${randomUUID()}`
  for(const input of ['data:image/png;base64,bm90IGFuIGltYWdl','data:image/png,'+png,motionRef.replace('image/gif','image/png')]){
    const response=await f.call('PUT',url,{refs:[input]});assert.equal(response.statusCode,400)
    assert.ok(response.json().reqId);assert.equal(response.headers['x-request-id'],response.json().reqId)
  }
})

test('批量导入独立动作，标签去重、持久化；损坏的 GIF、APNG 和动态 WebP 不入库',async t=>{
  const f=await fixture(t),upload=(id,bytes,query='')=>f.call('PUT',`/api/import/actions/${id}${query}`,bytes,{'content-type':'application/octet-stream'})
  const bytes=Buffer.from(png,'base64'),a=randomUUID(),b=randomUUID(),tags='?tag=one&tag=two&tag=one'
  assert.equal((await upload(a,bytes,tags)).statusCode,204)
  assert.equal((await upload(b,bytes,tags)).statusCode,204)
  assert.equal((await upload(a,bytes,tags)).statusCode,409)
  const animation=Buffer.alloc(20);animation.writeUInt32BE(8);animation.write('acTL',4)
  const apng=Buffer.concat([bytes.subarray(0,33),animation,bytes.subarray(33)])
  const webp=Buffer.from('524946461600000057454250565038580a00000002000000000000000000','hex')
  for(const bad of [Buffer.from('GIF89a'),apng,webp]){
    assert.equal((await upload(randomUUID(),bad)).statusCode,400)
    assert.equal((await f.call('PUT',`/api/assets/action/${randomUUID()}`,{refs:['data:image/png;base64,'+bad.toString('base64')]})).statusCode,400)
  }
  await f.restart();const state=await f.get()
  assert.deepEqual(state.actions.map(x=>[x.id,x.name,x.tags]),[[a,undefined,['one','two']],[b,undefined,['one','two']]])
  assert.deepEqual(state.jobs,[]);assert.notEqual(state.actions[0].refs[0],state.actions[1].refs[0])
  const update={refs:state.actions[0].refs,name:'编辑'}
  assert.deepEqual((await f.put('action',a,update)).actions[0].tags,['one','two'])
  assert.deepEqual((await f.put('action',a,{...update,tags:[]})).actions[0].tags,[])
})

test('角色 ZIP 受登录鉴权与分组约束，导出无成图的角色不创建任务',async t=>{
  const f=await fixture(t);f.token()
  const r=randomUUID(),a=randomUUID(),empty=randomUUID()
  for(const id of [r,empty])await f.put('role',id,{refs:[ref]})
  await f.put('action',a,{refs:[ref],tags:['a']});await f.post([{roleId:r,actionId:a}]);await f.idle()
  const url=`/api/roles/${r}/export.zip`
  assert.equal((await f.call('GET',url,undefined,{cookie:''})).statusCode,401)
  assert.equal((await f.call('GET',url+'?untagged=1')).statusCode,400)
  assert.equal((await f.call('GET',url+'?tag=b')).statusCode,400)
  assert.equal((await f.call('GET',`/api/roles/${empty}/export.zip`)).statusCode,400)
  const zip=await f.call('GET',url+'?tag=a')
  assert.equal(zip.statusCode,200);assert.match(zip.headers['content-type'],/application\/zip/);assert.match(zip.headers['content-disposition'],/attachment/);assert.equal(f.calls.length,1)
})

test('删除角色或动作覆盖整个行列并核对数量，不破坏其他成图和快照引用',async t=>{
  const f=await fixture(t);f.token()
  const [r,s,a,b]=Array.from({length:4},()=>randomUUID())
  const old=(await f.put('role',r,{refs:[ref]})).roles[0].refs[0]
  await f.put('role',s,{refs:[ref]});const actionRef=(await f.put('action',a,{refs:[ref],tags:['表情']})).actions[0].refs[0]
  await f.put('action',b,{refs:[],prompt:'转身'})
  const remove=(axis,id,pictureCount)=>f.call('DELETE',`/api/assets/${axis}/${id}`,{pictureCount})
  const pair=(roleId,actionId)=>({roleId,actionId})
  await f.post([pair(r,a),pair(r,b),pair(s,a),pair(s,b)]);await f.idle()
  await f.post([pair(r,a)]);const before=await f.idle()
  const current=(await f.put('role',r,{refs:[ref]})).roles[0].refs[0]
  assert.equal((await remove('role',a,3)).statusCode,404)
  assert.equal((await remove('action',a,2)).statusCode,409)
  assert.deepEqual((await f.get()).pictures,before.pictures)
  const result=await remove('action',a,3);assert.equal(result.statusCode,200,result.body)
  let state=result.json();assert.deepEqual(state.actions.map(x=>x.id),[b]);assert.deepEqual(state.pictures,before.pictures.filter(p=>p.actionId===b))
  for(const p of before.pictures)assert.equal((await f.call('GET',p.src)).statusCode,p.actionId===a?404:200)
  for(const j of before.recent)assert.equal((await f.call('GET',`/api/jobs/${j.id}/context`)).statusCode,j.actionId===a?404:200)
  assert.equal((await f.call('GET',actionRef)).statusCode,404);assert.equal((await f.call('GET',old)).statusCode,200)
  assert.equal((await remove('role',r,1)).statusCode,200);await f.restart();state=await f.get()
  assert.deepEqual(state.roles.map(x=>x.id),[s]);assert.deepEqual(state.recent.map(j=>[j.roleId,j.actionId]),[[s,b]])
  assert.deepEqual(state.pictures,before.pictures.filter(p=>p.roleId===s&&p.actionId===b))
  for(const src of [current,old])assert.equal((await f.call('GET',src)).statusCode,404)
  assert.equal((await remove('action',a,0)).statusCode,404)
})

test('生成中及排队的素材不可删除；任务结束后即可删除',async t=>{
  const f=await fixture(t);f.token(1);await f.restart()
  const [r,a,b]=Array.from({length:3},()=>randomUUID());await f.put('role',r,{refs:[ref]})
  for(const id of [a,b])await f.put('action',id,{refs:[],prompt:'动作'})
  const gate=Promise.withResolvers();f.respond(async()=>{await gate.promise;return success()})
  const remove=(axis,id,count)=>f.call('DELETE',`/api/assets/${axis}/${id}`,{pictureCount:count})
  try{
    const jobs=(await f.post([a,b].map(actionId=>({roleId:r,actionId})))).json().jobs
    assert.deepEqual(jobs.map(j=>j.status),['running','queued'])
    for(const [axis,id] of [['action',a],['action',b],['role',r]])assert.equal((await remove(axis,id,0)).statusCode,409)
  }finally{gate.resolve()}
  await f.idle();const result=await remove('role',r,2);assert.equal(result.statusCode,200)
  assert.equal(result.json().actions.length,2);assert.deepEqual(result.json().pictures,[])
  assert.equal((await remove('action',a,0)).statusCode,200)
})

test('画风模板按图号展开，预览引用过期或批内越界不提交；每张成图绑定自己的快照',async t=>{
  const f=await fixture(t);f.token(1);await f.restart()
  const [r,a,b,s]=Array.from({length:4},()=>randomUUID())
  const role=(await f.put('role',r,{refs:[ref,ref],prompt:'卷发'})).roles[0]
  const action=(await f.put('action',a,{refs:[ref],prompt:'转身'})).actions[0]
  await f.put('action',b,{refs:[],prompt:'低头'})
  const style=(await f.put('style',s,{name:'水彩',refs:[ref,ref],prompt:'淡彩'})).styles[0]
  const template='  透明罩染\n{{画风图2}}跟随{{角色图2}}\n位置{{动作图1}}再看{{画风图2}}。  '
  const images=[style.refs[1],role.refs[1],action.refs[0],style.refs[1]],p={roleId:r,actionId:a,styleId:s,styleName:'水彩',template,images}
  assert.equal((await f.post([p,{...p,actionId:b}])).statusCode,400)
  assert.equal((await f.post([{...p,images:images.toReversed()}])).statusCode,409)
  assert.deepEqual((await f.get()).jobs,[]);assert.equal(f.calls.length,0)
  const gate=Promise.withResolvers();f.respond(async()=>{await gate.promise;return success()})
  try{
    const response=await f.post([p,{roleId:r,actionId:b,styleId:s}]);assert.equal(response.statusCode,202,response.body)
    await f.put('style',s,{name:'另名',refs:[ref],prompt:'不同模板'})
    assert.equal((await f.call('DELETE',`/api/assets/style/${s}`)).statusCode,200)
  }finally{gate.resolve()}
  const state=await f.idle(),pic=state.pictures.find(p=>p.actionId===a),ctx=async pic=>(await f.call('GET',`/api/jobs/${pic.jobId}/context`)).json()
  const snapshot=await ctx(pic);assert.equal(snapshot.template,template);assert.deepEqual(snapshot.style,{id:s,name:'水彩'})
  assert.deepEqual(snapshot.imageLabels,['画风图2','角色图2','动作图1','画风图2']);assert.deepEqual(snapshot.content.map(p=>p.text??p.image_url),['  透明罩染\n',images[0],'跟随',images[1],'\n位置',images[2],'再看',images[3],'。  '])
  assert.equal((await f.call('GET',style.refs[1])).statusCode,200)
  assert.deepEqual(f.calls[0].input[0].content,snapshot.content.map(p=>p.type==='input_image'?{type:p.type,image_url:ref}:p))
  const batch=await ctx(state.pictures.find(p=>p.actionId===b));assert.match(batch.template,/低头/);assert.match(batch.template,/卷发/);assert.match(batch.template,/淡彩/);assert.deepEqual(batch.style,snapshot.style)
  await f.post([{roleId:r,actionId:a}]);const newest=(await f.idle()).pictures.at(-1)
  assert.notEqual(newest.jobId,pic.jobId);assert.equal((await ctx(newest)).style,undefined)
  await f.restart();assert.deepEqual(await ctx(pic),snapshot);assert.deepEqual((await f.get()).styles,[])
})

test('升级前图片保持无任务关联，新生成的图片单独可追溯',async t=>{
  const f=await fixture(t);f.token()
  const r=randomUUID(),a=randomUUID(),id=randomUUID();await f.put('role',r,{refs:[ref]});await f.put('action',a,{prompt:'无参考图',refs:[]})
  await f.restart(()=>{const db=new DatabaseSync(join(f.directory,'matrix.sqlite'));db.exec('DROP INDEX picture_job;ALTER TABLE pictures DROP COLUMN jobId');db.prepare('INSERT INTO pictures(id,roleId,actionId,file) VALUES(?,?,?,?)').run(id,r,a,'legacy.png');db.close()})
  await f.post([{roleId:r,actionId:a}]);const state=await f.idle()
  assert.deepEqual(state.pictures.map(p=>p.jobId),[null,state.recent[0].id])
})

test('上游错误保留图块限制、请求号和 SSE 失败信息，过滤凭据、输入及超长响应',async t=>{
  const f=await fixture(t);f.token();const r=randomUUID(),a=randomUUID(),pair={roleId:r,actionId:a}
  await f.put('role',r,{refs:[ref]});await f.put('action',a,{refs:[],prompt:'不应写入日志的原文'})
  const message='The image you provided requires 33592 patches after processing, exceeding the limit of 30000. token=secret2 unit-test-only Bearer private-token 不应写入日志的原文 '+ref
  for(const [response,required] of [
    [()=>Response.json({error:{code:'image_limit',param:'input',message}},{status:400,headers:{'x-oneapi-request-id':'req-limits'}}),[/HTTP 400/,/33592.*30000/,/image_limit/,/缩小.*像素/,/req-limits/]],
    [()=>sse({type:'response.failed',response:{error:{code:'invalid_input',message:'invalid dimensions'}}}),[/response.failed/,/invalid dimensions/,/invalid_input/]],
    [()=>Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),[/未完成/,/max_output_tokens/]],
    [()=>new Response('secret2'.repeat(5000),{status:400,headers:{'x-request-id':'req-large'}}),[/HTTP 400/,/req-large/]],
    [()=>new Response('<html>private-token</html>',{status:502,headers:{'Content-Type':'text/html'}}),[/HTTP 502/]]
  ]){
    f.respond(response);await f.post([pair]);const s=await f.idle(),reason=s.jobs[0].error
    for(const pattern of required)assert.match(reason,pattern)
    assert.doesNotMatch(reason,/secret2|unit-test-only|private-token|不应写入日志|data:image|iVBOR|<html>/)
    assert.ok(reason.length<1000);assert.deepEqual(s.pictures,[])
  }
})

test('手动重试保存失败记录，按原请求复用已删除画风的快照，拒绝重复提交，允许调整后产生新结果',async t=>{
  const f=await fixture(t);f.token();const [r,a,s]=Array.from({length:3},()=>randomUUID())
  await f.put('role',r,{refs:[ref]});await f.put('action',a,{refs:[],prompt:'原动作'});await f.put('style',s,{name:'旧画风',refs:[ref],prompt:'旧笔触'})
  f.respond(()=>Response.json({error:{message:'dimension limit'}},{status:400}));await f.post([{roleId:r,actionId:a,styleId:s}]);const first=(await f.idle()).jobs[0]
  await f.put('action',a,{refs:[],prompt:'新动作'});await f.call('DELETE',`/api/assets/style/${s}`);await f.restart()
  const retry=id=>f.call('POST',`/api/jobs/${id}/retry`),gate=Promise.withResolvers()
  f.respond(async()=>{await gate.promise;return new Response('',{status:429})})
  try{
    assert.equal((await f.call('POST',`/api/jobs/${first.id}/retry`,undefined,{cookie:''})).statusCode,401)
    assert.equal((await retry(first.id)).statusCode,202);assert.equal((await retry(first.id)).statusCode,409)
  }finally{gate.resolve()}
  const second=(await f.idle()).jobs[0];assert.notEqual(first.id,second.id);assert.deepEqual(f.calls[0],f.calls[1]);assert.equal(f.calls.length,2)
  const ctx=async id=>(await f.call('GET',`/api/jobs/${id}/context`)).json();assert.deepEqual((await ctx(second.id)).style,{id:s,name:'旧画风'});assert.equal((await ctx(second.id)).retryOf,first.id)
  const adjusted={roleId:r,actionId:a,retryOf:second.id,template:'调整后的输入',images:[]}
  f.respond(success);assert.equal((await f.post([adjusted])).statusCode,202)
  const state=await f.idle(),result=await ctx(state.pictures[0].jobId)
  assert.deepEqual(result.content,[{type:'input_text',text:'调整后的输入'}]);assert.equal(result.retryOf,second.id);assert.equal(result.style,undefined)
  assert.deepEqual(state.recent.map(j=>j.status),['done','failed','failed']);assert.deepEqual(state.recent[2],first)
  assert.equal((await f.post([adjusted])).statusCode,409);assert.equal((await retry(first.id)).statusCode,409);assert.equal((await retry(state.pictures[0].jobId)).statusCode,409);assert.equal(f.calls.length,3)
})

test('输入图按点击时宽高等比缩小，保持透明、方向和原图；重复引用、快照重试、调整及清理',async t=>{
  const f=await fixture(t);f.token();f.bounds('16','12')
  const [r,a,s]=Array.from({length:3},()=>randomUUID())
  // 三种真实格式：半透明区的横向 PNG，EXIF 6 的横向 JPEG，透明竖向 WebP。
  const wide='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAYAAAD/Rn+7AAAAPklEQVR4nM3O0QkAIBCAUHP/nQtaoJ+DfDiAi2H7NkfiJE7iJE7iJE7iJE7iJE7iJE7iJE7iJE7iJM7fAy8HdBgCJnfy3doAAAAASUVORK5CYII='
  const turned='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAMABgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAABwD/xAAYEAEAAwEAAAAAAAAAAAAAAAAAB0WDwv/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHREAAQMFAQAAAAAAAAAAAAAAAAEFgQIDNDWxsv/aAAwDAQACEQMRAD8AYhpLdPtwSxpLdPtwkDPm0TxRUw7C3PlQ0SRyUc//2Q=='
  const tall='data:image/webp;base64,UklGRiYAAABXRUJQVlA4TBkAAAAvC8ALEA8Q8x/zHwyBQIKQv82AA0T0P3IHAA=='
  const edge='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAYAAABr5z2BAAAAH0lEQVR4nGNkIAD+gxFuwMRAIWAaNYBhNAwYBkEYAAD1FAIWMOv+4wAAAABJRU5ErkJggg=='
  const role=(await f.put('role',r,{refs:[wide,edge,ref]})).roles[0],action=(await f.put('action',a,{refs:[turned]})).actions[0],style=(await f.put('style',s,{name:'水彩',refs:[tall]})).styles[0]
  const images=[role.refs[0],action.refs[0],style.refs[0],...role.refs],pair={roleId:r,actionId:a,styleId:s,styleName:'水彩',template:'{{角色图1}}{{动作图1}}{{画风图1}}{{角色图1}}{{角色图2}}{{角色图3}}',images}
  f.respond(()=>new Response('',{status:429}));await f.post([pair]);const first=(await f.idle()).jobs[0]
  assert.match(first.error,/429/)
  const urls=parts=>parts.filter(p=>p.type==='input_image').map(p=>p.image_url),payload=i=>urls(f.calls[i].input[0].content),ctx=async id=>(await f.call('GET',`/api/jobs/${id}/context`)).json()
  const sent=payload(0),snapshot=urls((await ctx(first.id)).content)
  assert.deepEqual(sent.slice(3),[sent[0],edge,ref]);assert.equal(snapshot[0],snapshot[3])
  const {initializeImageMagick,ImageMagick}=await import('@imagemagick/magick-wasm'),{readFile}=await import('node:fs/promises')
  await initializeImageMagick(await readFile(new URL(import.meta.resolve('@imagemagick/magick-wasm/magick.wasm'))))
  const decoded=url=>ImageMagick.read(Buffer.from(url.split(',')[1],'base64'),im=>[im.width,im.height,im.format,im.getPixels(p=>p.toByteArray(0,0,1,1,'RGBA')[3])])
  assert.deepEqual(sent.slice(0,3).map(decoded),[[16,8,'PNG',0],[6,12,'JPEG',255],[3,12,'WEBP',0]])
  for(const [i,original] of [wide,turned,tall].entries()){
    assert.deepEqual((await f.call('GET',images[i])).rawPayload,Buffer.from(original.split(',')[1],'base64'))
    assert.deepEqual((await f.call('GET',snapshot[i])).rawPayload,Buffer.from(sent[i].split(',')[1],'base64'))
  }
  f.bounds('4','4');await f.restart()
  await f.call('POST',`/api/jobs/${first.id}/retry`);const second=(await f.idle()).jobs[0]
  assert.deepEqual(payload(1),sent);assert.deepEqual(urls((await ctx(second.id)).content),snapshot)
  f.respond(success);await f.post([{...pair,retryOf:second.id}]);const result=(await f.idle()).pictures[0]
  assert.deepEqual(decoded(payload(2)[0]),[4,2,'PNG',0]);assert.deepEqual((await f.call('GET',result.src)).rawPayload,Buffer.from(png,'base64'))
  await f.call('DELETE',`/api/assets/role/${r}`,{pictureCount:1})
  for(const path of snapshot.slice(0,3))assert.equal((await f.call('GET',path)).statusCode,404)
  assert.equal((await f.call('GET',action.refs[0])).statusCode,200)
})

test('宽高各自默认 1536；无效配置不入队，缩图失败不发送也不替换原图',async t=>{
  const f=await fixture(t);f.token();const r=randomUUID(),a=randomUUID()
  const unreadable='data:image/jpeg;base64,/9j/AA==',role=(await f.put('role',r,{refs:[unreadable]})).roles[0];await f.put('action',a,{refs:[],prompt:'笑'})
  const p=[{roleId:r,actionId:a}],env={NEWAPI_API_KEY:'test',NEWAPI_RESPONSES_URL:endpoint}
  assert.deepEqual(readConfig(env).imageBounds,{width:1536,height:1536})
  assert.deepEqual(readConfig({...env,NEWAPI_INPUT_MAX_HEIGHT:'900'}).imageBounds,{width:1536,height:900})
  for(const [w,h] of [['0','12'],['1',''],['1.5','4'],['4','-1']]){f.bounds(w,h);assert.equal((await f.post(p)).statusCode,503)}
  assert.deepEqual((await f.get()).jobs,[])
  f.bounds('1','1');await f.post(p);const failed=(await f.idle()).jobs[0];assert.match(failed.error,/未发送到 New API/);assert.equal(f.calls.length,0)
  assert.deepEqual((await f.call('GET',role.refs[0])).rawPayload,Buffer.from([255,216,255,0]))
})

const motion=Buffer.from('R0lGODlhDAAMAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAADAAMAAAIFgABCBxIsKDBgwgTKlzIsKHDhxARBgQAIfkEAR4AAQAsAAAAAAwADACBAAD/AAAAAAAAAAAACBYAAQgcSLCgwYMIEypcyLChw4cQEQYEADs=','base64')
const motionRef='data:image/gif;base64,'+motion.toString('base64')
test('缩略图按需生成且需登录，限长边保留透明和动画，不改原文件；删除后回收缓存',async t=>{
  const f=await fixture(t),id=randomUUID(),wide=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=red@0.25:s=640x320,format=rgba','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'])
  const {actions}=await f.put('action',id,{refs:['data:image/png;base64,'+wide.toString('base64'),motionRef]})
  const [still,gif]=actions[0].refs,urls=[still,gif].map(src=>src.replace('/media/','/thumb/v1/'))
  assert.equal((await f.call('GET',urls[0],undefined,{cookie:''})).statusCode,401)
  const [a,b,animated]=await Promise.all([urls[0],urls[0],urls[1]].map(url=>f.call('GET',url)))
  assert.equal(a.statusCode,200,a.body);assert.equal(a.headers['content-type'],'image/webp');assert.deepEqual(a.rawPayload,b.rawPayload)
  assert.equal(a.headers.vary,'Cookie');assert.match(a.headers['cache-control'],/private.*immutable/)
  const probe=bytes=>JSON.parse(execFileSync('ffprobe',['-v','error','-count_frames','-show_entries','stream=width,height,pix_fmt,nb_read_frames','-of','json','pipe:0'],{input:bytes})).streams[0]
  const image=probe(a.rawPayload);assert.deepEqual([image.width,image.height],[360,180]);assert.match(image.pix_fmt,/a/)
  assert.equal(animated.headers['content-type'],'image/gif');assert.equal(probe(animated.rawPayload).nb_read_frames,probe(motion).nb_read_frames)
  assert.deepEqual((await f.call('GET',still)).rawPayload,wide);assert.deepEqual((await f.call('GET',gif)).rawPayload,motion)
  await f.restart();assert.equal((await f.call('GET',urls[0],undefined,{'if-none-match':a.headers.etag})).statusCode,304)
  await f.call('DELETE',`/api/assets/action/${id}`,{pictureCount:0})
  for(const [i,src] of [still,gif].entries()){
    assert.equal((await f.call('GET',urls[i])).statusCode,404)
    assert.equal(existsSync(join(f.directory,'thumbs-v1',basename(src)+(i?'.gif':'.webp'))),false)
  }
})
test('Seedance 按实际 GIF 引用选路：本地转码、托管 MP4、多模态模板、断线续查与双文件清理',async t=>{
  const tasks='https://ark.test/api/v3/contents/generations/tasks',signed='https://files.test/temporary?signature=private',out='https://cdn.test/result.mp4'
  const videoEnv={SEEDANCE_API_KEY:'video-test-key',SEEDANCE_MODEL:'ep-fixture',SEEDANCE_PROFILE:'2.5',SEEDANCE_BASE_URL:'https://ark.test/api/v3'}
  let uploads=0,creates=0,phase='missing',mp4,body,polled=Promise.withResolvers()
  const f=await fixture(t,{videoEnv,videoRequest:async(url,init)=>{
    if(url===out){assert.equal(init.headers?.Authorization,undefined);return new Response(mp4)}
    assert.equal(init.headers.Authorization,'Bearer video-test-key')
    if(url.endsWith('/files')){
      uploads++;assert.equal(init.body.get('purpose'),'agent');const blob=init.body.get('file');assert.equal(blob.type,'video/mp4')
      mp4=Buffer.from(await blob.arrayBuffer());assert.equal(mp4.toString('ascii',4,8),'ftyp');return Response.json({id:'f0'})
    }
    if(url.endsWith('/files/f0'))return Response.json({status:'active',...(phase!=='missing'&&{download_url:signed})})
    if(url===tasks){creates++;body=JSON.parse(init.body);return Response.json({id:'cgt-1'})}
    assert.equal(url,tasks+'/cgt-1');polled.resolve()
    if(phase==='pending')return Response.json({status:'running'})
    if(phase==='fail-read')return Response.json({error:{message:'download unavailable'}},{status:503})
    return Response.json({status:'succeeded',resolution:'720p',seed:0,content:{video_url:out}})
  }})
  const r=randomUUID(),a=randomUUID(),pair={roleId:r,actionId:a},role=(await f.put('role',r,{refs:[ref]})).roles[0]
  const action=(await f.put('action',a,{refs:[motionRef.replace('image/gif','image/png')]})).actions[0],src=action.refs[0],get=path=>f.call('GET',path),ctx=async id=>(await get(`/api/jobs/${id}/context`)).json()
  assert.match(src,/\.gif$/)
  assert.deepEqual((await get(src)).rawPayload,motion);assert.equal(uploads,0);assert.equal(creates,0)
  const info=await probe(join(f.directory,'media',basename(mp4Of(src))),'mov');assert.equal(info.seconds,2);assert.ok(info.width*info.height>=407696)
  const template='跟随{{动作图1}}的节奏，让{{角色图1}}重复{{动作图1}}',p={...pair,template,images:[src,role.refs[0],src]}
  assert.equal((await f.post([p])).statusCode,202);const missing=(await f.idle()).jobs[0]
  assert.match(missing.error,/下载 URL/);assert.equal(creates,0);assert.equal(uploads,1)
  phase='pending';await f.call('POST',`/api/jobs/${missing.id}/retry`);await waitForSlot(polled)
  assert.equal(creates,1);assert.equal(uploads,2);assert.equal(body.model,'ep-fixture');assert.equal(body.omni_reference_task_type,'edit');assert.equal(body.ratio,'adaptive');assert.equal(body.duration,-1)
  assert.equal(body.generate_audio,false)
  assert.deepEqual(body.content,[{type:'text',text:'跟随【视频1】的节奏，让【图片1】重复【视频2】'},{type:'video_url',role:'reference_video',video_url:{url:signed}},{type:'image_url',role:'reference_image',image_url:{url:ref}},{type:'video_url',role:'reference_video',video_url:{url:signed}}])
  await f.restart(()=>{phase='fail-read'});const interrupted=(await f.idle()).jobs[0],saved=await ctx(interrupted.id)
  assert.equal(saved.videoMode,'edit');const sent=saved.videoSources[src];assert.equal((await probe(join(f.directory,'media',basename(sent)),'mov')).seconds,4);assert.deepEqual((await get(sent)).rawPayload,mp4)
  assert.deepEqual(saved.videoParams,{omni_reference_task_type:'edit',generate_audio:false,ratio:'adaptive',duration:-1});assert.equal(saved.videoOutput,undefined)
  assert.equal(saved.remoteId,'cgt-1');assert.equal(saved.resumable,true);assert.doesNotMatch(JSON.stringify(saved),/signature=|video-test-key/);assert.equal(creates,1)
  phase='success';await f.call('POST',`/api/jobs/${interrupted.id}/retry`);let state=await f.idle()
  assert.equal(state.recent[0].status,'done',state.recent[0].error);assert.equal(uploads,2);assert.equal(creates,1)
  const pic=state.pictures[0];assert.match(pic.src,/\.gif$/);assert.equal((await get(pic.src)).rawPayload.toString('ascii',0,3),'GIF');assert.deepEqual((await get(pic.videoSrc)).rawPayload,mp4)
  const result=await ctx(pic.jobId);assert.deepEqual(result.videoParams,saved.videoParams);assert.deepEqual(result.videoOutput,{...await probe(join(f.directory,'media',basename(pic.videoSrc)),'mov'),resolution:'720p',seed:0})
  assert.equal((await f.call('GET',pic.videoSrc,undefined,{cookie:''})).statusCode,401)
  const zip=await get(`/api/roles/${r}/export.zip`);assert.match(zip.rawPayload.toString('latin1'),/001\.mp4/);assert.match(zip.rawPayload.toString('latin1'),/001\.gif/)
  // 模板不引用 GIF 时只检查图片网关配置，不上传、不创建视频。
  const still={...pair,template:'{{角色图1}}',images:role.refs};assert.equal((await f.post([still])).statusCode,503);f.token();await f.post([still]);state=await f.idle()
  assert.equal(state.pictures.length,2);assert.equal(f.calls.length,1);assert.equal(uploads,2);assert.equal(creates,1)
  await f.call('DELETE',`/api/pictures/${pic.id}`);assert.equal((await get(pic.videoSrc)).statusCode,404);assert.equal((await get(pic.src)).statusCode,404)
  await f.call('DELETE',`/api/assets/action/${a}`,{pictureCount:1});assert.equal((await get(src)).statusCode,404);assert.equal((await get(mp4Of(src))).statusCode,404)
  assert.equal((await get(sent)).statusCode,404)
})
test('GIF 仅限动作；批量导入保留标签且不调用云端，拒绝超长、损坏或缺少视频配置的请求',async t=>{
  let calls=0;const f=await fixture(t,{videoRequest:()=>{calls++;throw Error('unexpected request')}}),a=randomUUID(),r=randomUUID()
  for(const axis of ['role','style'])assert.equal((await f.call('PUT',`/api/assets/${axis}/${randomUUID()}`,{name:'x',refs:[motionRef]})).statusCode,400)
  const upload=(id,data)=>f.call('PUT',`/api/import/actions/${id}?tag=循环`,data,{'content-type':'application/octet-stream'}),long=Buffer.from(motion)
  const gce=Buffer.from([0x21,0xf9,4]);for(let i=long.indexOf(gce);i>=0;i=long.indexOf(gce,i+7))long.writeUInt16LE(2000,i+4)
  assert.equal((await upload(randomUUID(),long)).statusCode,400);assert.equal((await upload(randomUUID(),motion.subarray(0,14))).statusCode,400)
  const added=await upload(a,motion);assert.equal(added.statusCode,204,added.body);assert.deepEqual((await f.get()).actions[0].tags,['循环'])
  await f.put('role',r,{refs:[ref]});f.token();assert.equal((await f.post([{roleId:r,actionId:a}])).statusCode,503)
  assert.deepEqual((await f.get()).jobs,[]);assert.equal(calls,0)
})

test('Flash 显式视频模式、纯图片及 2.0 的边界',async t=>{
  const videoEnv={SEEDANCE_MODEL:'doubao-seedance-2-5-flash',SEEDANCE_API_KEY:'unit-test'},requests=[]
  const f=await fixture(t,{videoEnv,videoRequest:async(url,init)=>{
    if(url.endsWith('/files'))return Response.json({download_url:'https://files.test/ref.mp4'})
    if(init.method==='POST'){requests.push(JSON.parse(init.body));return Response.json({id:'cgt-test'})}
    return Response.json({status:'failed',error:{message:'terminal'}})
  }}),roleId=randomUUID(),actionId=randomUUID(),pair={roleId,actionId}
  const role=(await f.put('role',roleId,{refs:[ref]})).roles[0],action=(await f.put('action',actionId,{refs:[motionRef]})).actions[0],gif=action.refs[0]
  assert.equal((await f.get()).videoModesEnabled,true)
  for(const videoMode of ['reference','extend','auto','edit']){
    assert.equal((await f.post([{...pair,videoMode}])).statusCode,202)
    const {id}= (await f.idle()).recent[0],ctx=(await f.call('GET',`/api/jobs/${id}/context`)).json(),req=requests.at(-1)
    assert.equal(ctx.videoMode,videoMode);assert.equal(req.omni_reference_task_type,videoMode)
    assert.equal(req.content[0].text,'用角色图的角色重绘参考视频\n以下是角色图：【图片1】以下是动作参考：【视频1】');assert.equal(ctx.videoPrompt,req.content[0].text)
    assert.equal(req.ratio,videoMode==='reference'?undefined:'adaptive')
    assert.equal(req.duration,['edit','auto'].includes(videoMode)?-1:undefined)
    assert.equal(Boolean(ctx.videoSources?.[gif]),['auto','edit'].includes(videoMode))
  }
  f.token();const still={...pair,template:'{{角色图1}}',images:role.refs}
  assert.equal((await f.post([{...still,videoMode:'edit'}])).statusCode,400)
  assert.equal((await f.post([{...pair,videoMode:'unknown'}])).statusCode,400)
  assert.equal((await f.post([still])).statusCode,202);await f.idle()
  assert.equal(f.calls.length,1);assert.equal(requests.length,4)
  videoEnv.SEEDANCE_MODEL='doubao-seedance-2-0-mini';assert.equal((await f.get()).videoModesEnabled,false)
  assert.equal((await f.post([{...pair,videoMode:'edit'}])).statusCode,400)
  assert.equal((await f.post([pair])).statusCode,202);await f.idle();assert.equal(requests.length,5);assert.equal(requests.at(-1).omni_reference_task_type,undefined)
})

test('GIF 成品保留原视频帧时间戳，最高每 10 ms 一帧，不补帧',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'draw-gif-timing-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const timestamps=(file,isGif)=>JSON.parse(execFileSync('ffprobe',['-v','error',...(isGif?['-min_delay','0','-ignore_loop','1']:[]),'-select_streams','v:0','-show_entries','frame=best_effort_timestamp_time','-of','json',file])).frames.map(f=>Math.round(Number(f.best_effort_timestamp_time)*100))
  for(const [rate,vfr] of [['8',false],['24',false],['30000/1001',false],['60',false],['100',false],['240',false],['24',true]]){
    const mp4=join(dir,'source.mp4'),gif=join(dir,'output.gif')
    execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i',`testsrc2=s=32x32:r=${rate}:d=0.5`,...(vfr?['-vf','setpts=PTS+if(gte(N\\,3)\\,4\\,0)']:[]),'-fps_mode','vfr','-c:v','libx264',mp4])
    const info=await previewGif(mp4,gif),end=Math.round(info.seconds*100)
    assert.deepEqual(timestamps(gif,true),[...new Set(timestamps(mp4,false))].filter(ts=>ts<end),`${rate} fps; VFR=${vfr}`)
  }
})

test('多次原词重试：出图即停、耗尽停止、必败错误停手、取消终止链条且冷却不阻塞他格',async t=>{
  const f=await fixture(t,{retryDelayMs:15});f.token()
  const [r,a,b]=Array.from({length:3},()=>randomUUID())
  await f.put('role',r,{refs:[ref]});await f.put('action',a,{refs:[],prompt:'微笑'});await f.put('action',b,{refs:[],prompt:'挥手'})
  // 1) 初始失败，选择重试 5 次，在第 3 次出图并立即停止。
  let n=0
  f.respond(()=>++n<=3?Response.json({status:'completed',output:[]}):success())
  await f.post([{roleId:r,actionId:a}]);const initial=(await f.idle()).jobs[0]
  assert.equal(initial.status,'failed');assert.equal(initial.retryable,true)
  for(const bad of [0,21,1.5,'5'])assert.equal((await f.call('POST',`/api/jobs/${initial.id}/retry`,{maxAttempts:bad})).statusCode,400)
  assert.equal((await f.call('POST',`/api/jobs/${initial.id}/retry`,{maxAttempts:5})).statusCode,202)
  let state=await f.idle()
  assert.equal(state.pictures.length,1);assert.equal(f.calls.length,4)
  const winner=state.pictures[0],winCtx=(await f.call('GET',`/api/jobs/${winner.jobId}/context`)).json()
  assert.deepEqual(winCtx.retryPlan,{attempt:3,total:5})
  assert.deepEqual(state.recent.slice(0,4).map(j=>[j.status,j.retryAttempt,j.retryTotal]),[['done',3,5],['failed',2,5],['failed',1,5],['failed',undefined,undefined]])

  // 2) 全部耗尽（3 次均 429），停在 3/3。
  f.respond(()=>new Response('',{status:429}))
  await f.post([{roleId:r,actionId:a}]);const fail2=(await f.idle()).jobs[0]
  assert.equal((await f.call('POST',`/api/jobs/${fail2.id}/retry`,{maxAttempts:3})).statusCode,202)
  state=await f.idle()
  assert.equal(state.jobs[0].status,'failed');assert.equal(state.jobs[0].retryAttempt,3);assert.equal(state.jobs[0].retryTotal,3)
  assert.equal(f.calls.length,8)

  // 3) 401 令牌无效与图块超限属于必败错误，第 1 次失败后立即停手。
  for(const reply of [
    ()=>new Response('',{status:401}),
    ()=>Response.json({error:{message:'requires 33592 patches after processing, exceeding the limit of 30000'}},{status:400})
  ]){
    const latest=(await f.get()).jobs[0],before=f.calls.length
    f.respond(reply)
    assert.equal((await f.call('POST',`/api/jobs/${latest.id}/retry`,{maxAttempts:5})).statusCode,202)
    state=await f.idle()
    assert.equal(f.calls.length,before+1)
    assert.equal(state.jobs[0].status,'failed');assert.equal(state.jobs[0].retryAttempt,1);assert.equal(state.jobs[0].retryTotal,5)
    assert.match(state.jobs[0].error,/已停止剩余重试/)
  }

  // 4) 冷却期间不阻塞其他格子，且取消排队中的下一次重试会终止整条链。
  const slow=await fixture(t,{retryDelayMs:5000});slow.token(1);await slow.restart()
  await slow.put('role',r,{refs:[ref]});await slow.put('action',a,{refs:[],prompt:'甲'});await slow.put('action',b,{refs:[],prompt:'乙'})
  slow.respond(()=>new Response('',{status:429}))
  await slow.post([{roleId:r,actionId:a}]);const failedA=(await slow.idle()).jobs[0]
  let callsA=0
  slow.respond(opts=>{const text=JSON.parse(opts.body).input[0].content[0].text;if(text.startsWith('甲')){callsA++;return new Response('',{status:429})}return success()})
  assert.equal((await slow.call('POST',`/api/jobs/${failedA.id}/retry`,{maxAttempts:4})).statusCode,202)
  const until=Date.now()+2000;let queuedNext
  while(Date.now()<until){const s=await slow.get();queuedNext=s.jobs.find(j=>j.actionId===a&&j.status==='queued'&&j.retryAttempt===2);if(queuedNext)break;await new Promise(ok=>setTimeout(ok,10))}
  assert.ok(queuedNext,'应在冷却中排入第 2 次重试')
  // 此时唯一并发槽空闲，他格 b 必须能立即执行并完成，不被 a 的 5 秒冷却堵住。
  await slow.post([{roleId:r,actionId:b}])
  const waitB=Date.now()+2000;let doneB=false
  while(Date.now()<waitB){if((await slow.get()).pictures.some(p=>p.actionId===b)){doneB=true;break}await new Promise(ok=>setTimeout(ok,10))}
  assert.equal(doneB,true)
  assert.equal((await slow.call('POST',`/api/jobs/${queuedNext.id}/cancel`)).statusCode,200)
  const settled=await slow.idle()
  assert.equal(callsA,1);assert.equal(settled.recent.find(j=>j.id===queuedNext.id).status,'cancelled')
})

test('视频任务仅支持单次重试，拒绝多次自动重试',async t=>{
  const videoEnv={SEEDANCE_API_KEY:'offline',SEEDANCE_MODEL:'ep-test'}
  const f=await fixture(t,{videoEnv,videoRequest:async()=>Response.json({error:{message:'boom'}},{status:500})})
  const r=randomUUID(),a=randomUUID();await f.put('role',r,{refs:[ref]});await f.put('action',a,{refs:[motionRef]})
  await f.post([{roleId:r,actionId:a}]);const failed=(await f.idle()).jobs[0]
  assert.equal(failed.kind,'video')
  assert.equal((await f.call('POST',`/api/jobs/${failed.id}/retry`,{maxAttempts:3})).statusCode,400)
  assert.equal((await f.call('POST',`/api/jobs/${failed.id}/retry`,{maxAttempts:1})).statusCode,202)
  await f.idle()
})
