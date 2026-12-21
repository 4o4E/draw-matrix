import Fastify from 'fastify'
import serveStatic from '@fastify/static'
import Piscina from 'piscina'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { defaultConcurrency, defaultPrompt, generateImage, requestContent } from './newapi.mjs'
import { cleanTags, registerExport, referenceFormat } from './library.mjs'
import {arkClient,supportsVideoMode,videoPrompt} from './seedance.mjs'
import {isGif,mp4Of,editMp4Of,editVideoSources,prepareGif,previewGif,probe} from './video-media.mjs'
import { compileTemplate, initialTemplate, usesVideo, videoModes, videoParameters } from './composition.mjs'
import { protect } from './access.mjs'
import {registerThumbnails} from './thumbnails.mjs'

import {invalid,registerHttpErrors,errorDetails} from './http-errors.mjs'

// Node 22 未给 SQLite 的一次性提示分配独立 warning code。仅在同步加载这个内置模块时过滤该提示。
function loadSQLite(){
  const emit=process.emitWarning
  process.emitWarning=function(message,type,...rest){
    if(type==='ExperimentalWarning' && message==='SQLite is an experimental feature and might change at any time')return
    return emit.call(this,message,type,...rest)
  }
  try{return process.getBuiltinModule('node:sqlite')}finally{process.emitWarning=emit}
}
const {DatabaseSync}=loadSQLite()
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const maxRetryAttempts=20
function formatJob({id,roleId,actionId,status,error,retryAttempt,retryTotal,kind,retryable,resumable}){
  return {id,roleId,actionId,status,error,
    ...(retryAttempt&&retryTotal&&{retryAttempt,retryTotal}),
    ...(kind==='video'&&{kind}),
    ...(retryable?{retryable:true}:{}),
    ...(resumable?{resumable:true}:{})}
}

const scaledRef=(src,{width,height})=>src.replace(/\.(\w+)$/,`-${width}x${height}.$1`)
function sentContent({content,resized}){
  return resized?content.map(p=>resized[p.image_url]?{...p,image_url:resized[p.image_url]}:p):content
}
function* inputRefs(raw) {
  const input=JSON.parse(raw)
  if(input.content){
    for(const part of input.content)if(part.type==='input_image'){
      yield part.image_url
      // 尚在准备或中途失败的任务也可能已写出部分缩图；按相同规则保护及回收。
      if(input.imageBounds&&!isGif(part.image_url))yield scaledRef(part.image_url,input.imageBounds)
    }
  }else{
    yield* input.role.refs
    yield* input.action.refs
  }
}

export function createApp({directory,dist,config,getVideoProfile,loginToken,concurrency=defaultConcurrency,generate=generateImage,videoRequest=fetch,videoPollMs=5000,retryDelayMs=3000,logStream}) {
  // Fastify 在响应头已发出后以 warn 记录流错误，客户端取消下载是 info；不打印正常访问流水。
  const app=Fastify({logger:{level:'warn',stream:logStream,serializers:{err:errorDetails}},bodyLimit:64*1024*1024})
  registerHttpErrors(app)
  protect(app,loginToken)
  const media=join(directory,'media'); mkdirSync(media,{recursive:true})
  const resizer=new Piscina({filename:new URL('./input-images.mjs',import.meta.url).href,minThreads:0,maxThreads:1,idleTimeout:60_000})
  const promptFile=join(directory,'prompt.txt')
  let instruction=existsSync(promptFile)?readFileSync(promptFile,'utf8'):defaultPrompt
  const db=new DatabaseSync(join(directory,'matrix.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, axis TEXT NOT NULL, name TEXT, prompt TEXT NOT NULL, refs TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS action_tags(actionId TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY(actionId,tag)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY, roleId TEXT NOT NULL REFERENCES assets, actionId TEXT NOT NULL REFERENCES assets,
      status TEXT NOT NULL, input TEXT NOT NULL, error TEXT);
    DROP INDEX IF EXISTS active_pair;
    CREATE UNIQUE INDEX IF NOT EXISTS executing_pair ON jobs(roleId,actionId) WHERE status IN ('running','cancelling');
    CREATE INDEX IF NOT EXISTS job_history ON jobs(roleId,actionId,id DESC);
    CREATE TABLE IF NOT EXISTS pictures(id TEXT PRIMARY KEY, roleId TEXT NOT NULL REFERENCES assets, actionId TEXT NOT NULL REFERENCES assets, file TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS picture_pair ON pictures(roleId,actionId);`)
  // 旧图没有可靠的任务对应关系（历史版本可单独删除），保持 NULL，不按时间或序号猜测。
  if(!db.prepare('PRAGMA table_info(pictures)').all().some(c=>c.name==='jobId'))
    db.exec('ALTER TABLE pictures ADD COLUMN jobId INTEGER REFERENCES jobs(id)')
  db.exec('CREATE INDEX IF NOT EXISTS picture_job ON pictures(jobId) WHERE jobId IS NOT NULL')
  if(!db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='remoteId'))db.exec('ALTER TABLE jobs ADD COLUMN remoteId TEXT')
  if(!db.prepare('PRAGMA table_info(assets)').all().some(c=>c.name==='position'))
    db.exec('BEGIN IMMEDIATE; ALTER TABLE assets ADD COLUMN position INTEGER NOT NULL DEFAULT 0; UPDATE assets SET position=rowid; COMMIT')
  db.exec('CREATE INDEX IF NOT EXISTS asset_order ON assets(axis,position)')
  const setRemote=db.prepare('UPDATE jobs SET remoteId=? WHERE id=?'),stopping=new AbortController()
  const asset=db.prepare('SELECT id,axis,name,prompt,refs FROM assets WHERE id=?'), allAssets=db.prepare(`SELECT *,row_number() OVER (PARTITION BY axis ORDER BY rowid) AS ordinal,CASE WHEN axis='action' THEN
    (SELECT json_group_array(tag) FROM action_tags WHERE actionId=assets.id) END AS tags FROM assets ORDER BY axis,position,rowid`)
  const clearTags=db.prepare('DELETE FROM action_tags WHERE actionId=?'),addTag=db.prepare('INSERT INTO action_tags(actionId,tag) VALUES(?,?)')
  const storedTags=db.prepare('SELECT json_group_array(tag ORDER BY tag) AS tags FROM action_tags WHERE actionId=?')
  const save=db.prepare('INSERT INTO assets(id,axis,name,prompt,refs,position) VALUES(?,?,?,?,?,(SELECT coalesce(max(position),0)+1 FROM assets WHERE axis=?)) ON CONFLICT(id) DO UPDATE SET name=excluded.name,prompt=excluded.prompt,refs=excluded.refs')
  const allPics=db.prepare("SELECT id,roleId,actionId,jobId,'/media/'||file AS src,CASE WHEN file LIKE '%.gif' THEN '/media/'||substr(file,1,length(file)-4)||'.mp4' END AS videoSrc FROM pictures ORDER BY rowid")
  const jobFields=`id,roleId,actionId,status,error,json_extract(input,'$.retryPlan.attempt') AS retryAttempt,json_extract(input,'$.retryPlan.total') AS retryTotal,json_extract(input,'$.kind') AS kind,CASE WHEN json_extract(input,'$.content') IS NOT NULL THEN 1 ELSE 0 END AS retryable,CASE WHEN remoteId IS NOT NULL AND status='failed' AND coalesce(json_extract(input,'$.remoteTerminal'),0)=0 THEN 1 ELSE 0 END AS resumable`
  const lastJobs=db.prepare(`SELECT ${jobFields} FROM jobs j WHERE status IN ('running','queued','cancelling')
    OR (status='failed' AND NOT EXISTS(SELECT 1 FROM jobs newer WHERE newer.roleId=j.roleId AND newer.actionId=j.actionId AND newer.id>j.id)) ORDER BY id`)
  const recent=db.prepare(`SELECT ${jobFields} FROM jobs WHERE status IN ('done','failed','cancelled') ORDER BY id DESC LIMIT 20`)
  // 各格按提交顺序取任务。跳过正在执行的格子，不堵住其他格子的并行槽。
  const nextCandidates=db.prepare(`SELECT * FROM jobs j WHERE status='queued' AND NOT EXISTS
    (SELECT 1 FROM jobs busy WHERE busy.roleId=j.roleId AND busy.actionId=j.actionId AND busy.status IN ('running','cancelling'))
    AND NOT EXISTS (SELECT 1 FROM jobs earlier WHERE earlier.roleId=j.roleId AND earlier.actionId=j.actionId AND earlier.status='queued' AND earlier.id<j.id) ORDER BY id`)
  const mark=db.prepare('UPDATE jobs SET status=?,error=? WHERE id=?')
  const enqueue=db.prepare("INSERT INTO jobs(roleId,actionId,status,input) VALUES(?,?,'queued',?)")
  const jobContext=db.prepare('SELECT j.input,j.status,j.remoteId,p.file FROM jobs j LEFT JOIN pictures p ON p.jobId=j.id WHERE j.id=?'),saveContext=db.prepare('UPDATE jobs SET input=? WHERE id=?')
  const active=db.prepare("SELECT 1 FROM jobs WHERE roleId=? AND actionId=? AND status IN ('queued','running','cancelling')"), filled=db.prepare('SELECT 1 FROM pictures WHERE roleId=? AND actionId=? LIMIT 1')
  const jobById=db.prepare('SELECT * FROM jobs WHERE id=?'),latestId=db.prepare('SELECT id FROM jobs WHERE roleId=? AND actionId=? ORDER BY id DESC LIMIT 1')
  const record=db.prepare('INSERT INTO pictures(id,roleId,actionId,file,jobId) VALUES(?,?,?,?,?)')
  let revision=Date.now(), closing=false
  const running=new Map(),cooldowns=new Map()
  function clearCooldown(id){
    const timer=cooldowns.get(id)
    if(timer){clearTimeout(timer);cooldowns.delete(id)}
  }
  function scheduleCooldown(id){
    clearCooldown(id)
    const timer=setTimeout(()=>{cooldowns.delete(id);startWorker()},retryDelayMs)
    cooldowns.set(id,timer)
  }
  function state() {
    const groups={role:[],action:[],style:[]}
    for(const {id,axis,name,ordinal,prompt,refs,tags} of allAssets.all())groups[axis].push({id,...(name?{name}:{ordinal}),prompt,refs:JSON.parse(refs),...(tags && {tags:JSON.parse(tags)})})
    return {revision,roles:groups.role,actions:groups.action,styles:groups.style,pictures:allPics.all(),jobs:lastJobs.all().map(formatJob),recent:recent.all().map(formatJob),instruction,defaultPrompt,concurrency,videoModesEnabled:supportsVideoMode(getVideoProfile())}
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');try {const value=fn();db.exec('COMMIT');return value} catch(e){db.exec('ROLLBACK');throw e}
  }
  async function execute(job,signal) {
      const outputFiles=[]
      let input
      try {
        input=JSON.parse(job.input)
        const video=input.kind==='video',current=config(input.kind),cfg={...current,model:input.model??current.model,toolModel:input.toolModel??current.toolModel,profile:input.profile??current.profile}
        if(video && input.endpoint && input.endpoint!==current.endpoint)throw Error('Seedance 端点已改变，不能向新地址发送旧任务；请恢复配置，或调整后创建新任务。')
        let content=input.content
        if(!content){
          // 旧队列未保存完整请求，按该任务提交时的规则还原；不套用新的覆盖规则。
          content=requestContent({...input,action:{refs:input.action.refs}})
          if(input.action.prompt)content.push({type:'input_text',text:`动作要求：${input.action.prompt}`})
        }
        input.content=content
        if(input.imageBounds && input.resized===undefined){
          const images=new Map()
          for(const p of content)if(p.type==='input_image'&&!isGif(p.image_url))images.set(p.image_url,scaledRef(p.image_url,input.imageBounds))
          input.resized=images.size?await resizer.run({media,images,...input.imageBounds}):null
        }
        signal.throwIfAborted()
        if((input.videoMode==='edit'||input.videoMode==='auto')&&!input.videoSources)input.videoSources=await editVideoSources(media,content)
        signal.throwIfAborted()
        // 旧任务若需重新提交，沿用当时的模式；仅续查的任务不能补写未经记录的请求参数。
        if(video&&!job.remoteId&&!input.videoParams)input.videoParams=videoParameters(input.videoMode??(supportsVideoMode(cfg.profile)?'reference':undefined))
        // 历史与原样重试使用发送的同一份文件，素材库始终保留原图。
        Object.assign(input,{model:cfg.model,toolModel:cfg.toolModel})
        saveContext.run(JSON.stringify(input),job.id)
        const actual=sentContent(input),id=randomUUID()
        let file
        if(video){
          const client=arkClient(cfg,actual,AbortSignal.any([signal,stopping.signal]),videoRequest)
          let remoteId=job.remoteId
          if(!remoteId){remoteId=await client.submit(media,input);setRemote.run(remoteId,job.id);revision++}
          signal.throwIfAborted()
          file=id+'.gif';const gif=join(media,file),mp4=mp4Of(gif);outputFiles.push(gif,mp4)
          const result=await client.download(remoteId,mp4,videoPollMs)
          input.videoOutput={...result,...await previewGif(mp4,gif,signal)}
        }else{
          const {bytes,format}=await generate(actual,media,{...cfg,signal})
          signal.throwIfAborted()
          file=`${id}.${format}`;writeFileSync(join(media,file),bytes,{flag:'wx'});outputFiles.push(join(media,file))
        }
        signal.throwIfAborted()
        transaction(()=>{if(video)saveContext.run(JSON.stringify(input),job.id);record.run(id,job.roleId,job.actionId,file,job.id);mark.run('done',null,job.id)})
      } catch(e) {
        for(const file of outputFiles)rmSync(file,{force:true})
        if(signal.aborted){mark.run('cancelled',null,job.id);revision++;return}
        if(closing && input?.kind==='video' && e.name==='AbortError'){
          return
        }
        if(e.terminal){input.remoteTerminal=true;saveContext.run(JSON.stringify(input),job.id)}
        // 上游可能已计费。默认单次点击最多发一次请求；只有用户显式选择多次重试时才按剩余次数链式补派。
        const code=e.cause?.code??e.code
        const baseReason=e.statusCode===503 || /^(?:New API |Seedance |输入图无法读取或缩放|视频处理失败)/.test(e.message) ? e.message : input?.kind==='video'?'Seedance 网络连接或本地文件处理失败。已保存的方舟任务号可继续查询；未自动重新提交。':e.name==='TimeoutError' ? 'New API 超时，未自动重试。' : `生成未完成：请检查网关连接、TLS 证书和本机存储。${typeof code==='string' && /^[A-Z0-9_]{1,48}$/.test(code)?`错误码：${code}。`:''}未自动重试。`
        const nonRetryable=Boolean(e.nonRetryable || e.statusCode===503 || /^输入图无法读取或缩放/.test(e.message))
        const plan=input?.kind!=='video' && input?.retryPlan
        const hasMore=Boolean(plan && plan.attempt<plan.total)
        const willRetry=!closing && hasMore && !nonRetryable
        const cleanedReason=baseReason.replace(/[，；]?未自动重试。$/,'')
        const reason=willRetry ? `${cleanedReason}${cleanedReason.endsWith('。')?'':'；'}即将自动第 ${plan.attempt+1}/${plan.total} 次重试。`
          : hasMore && nonRetryable ? `${baseReason}（原样重试无法解决此错误，已停止剩余重试。）` : baseReason
        app.log.error({jobId:job.id,reason,...errorDetails(e)},'generation.failed')
        let nextRetryId
        transaction(()=>{
          mark.run('failed',reason,job.id)
          if(willRetry){
            const {remoteTerminal,...snapshot}=input
            nextRetryId=Number(enqueue.run(job.roleId,job.actionId,JSON.stringify({...snapshot,retryOf:job.id,retryPlan:{attempt:plan.attempt+1,total:plan.total}})).lastInsertRowid)
          }
        })
        if(nextRetryId!==undefined && retryDelayMs>0)scheduleCooldown(nextRetryId)
      }
      revision++
  }
  function startWorker() {
    while(!closing && running.size<concurrency) {
      const job=nextCandidates.all().find(candidate=>!cooldowns.has(candidate.id))
      if(!job)break
      mark.run('running',null,job.id);revision++
      const controller=new AbortController()
      const task=execute(job,controller.signal).finally(()=>{running.delete(job.id);startWorker()})
      running.set(job.id,{controller,task})
    }
  }
  app.register(serveStatic,{root:dist,index:'index.html',cacheControl:false})
  app.register(serveStatic,{root:media,prefix:'/media/',decorateReply:false,index:false,cacheControl:false})
  const discardThumb=registerThumbnails(app,directory,media)
  app.get('/api/health',async()=>({service:'draw-matrix',login:'required'}))
  app.put('/api/prompt',async req=>{
    const text=req.body?.instruction
    if(typeof text!=='string' || !text.trim())throw invalid('生成提示词不能为空。')
    writeFileSync(promptFile+'.tmp',text.trim(),'utf8');renameSync(promptFile+'.tmp',promptFile)
    instruction=text.trim();revision++;return state()
  })
  app.get('/api/state',async()=>state())
  const ordered=db.prepare('SELECT id FROM assets WHERE axis=? ORDER BY position,rowid'),setPosition=db.prepare('UPDATE assets SET position=? WHERE id=?')
  app.put('/api/order/:axis',async req=>{
    const {axis}=req.params,{original,ids}=req.body??{}
    if(!['role','action'].includes(axis)||!Array.isArray(original)||!Array.isArray(ids))throw invalid('请选择角色或动作的排列顺序。')
    transaction(()=>{
      const rows=ordered.all(axis)
      if(rows.length!==original.length||rows.some(({id},i)=>id!==original[i]))throw invalid('素材或顺序已变化，请重新打开排序。',409)
      const wanted=new Set(ids)
      if(ids.length!==rows.length||wanted.size!==rows.length||rows.some(({id})=>!wanted.has(id)))throw invalid('排序必须包含该类型全部素材且不重复。')
      ids.forEach((id,i)=>setPosition.run(i+1,id))
    })
    revision++;return state()
  })
  app.post('/api/jobs/:id/cancel',async(req,reply)=>{
    const job=jobById.get(req.params.id)
    if(!job)throw invalid('任务不存在。',404)
    if(job.status==='queued'){clearCooldown(job.id);mark.run('cancelled',null,job.id);startWorker()}
    else if(job.status==='running'){mark.run('cancelling',null,job.id);running.get(job.id).controller.abort()}
    else if(job.status!=='cancelling'&&job.status!=='cancelled')throw invalid('任务已结束，无法取消。',409)
    revision++;return reply.send(state())
  })
  app.get('/api/jobs/:id/context',async req=>{
    const row=jobContext.get(req.params.id)
    if(!row)throw invalid('任务不存在。',404)
    const input=JSON.parse(row.input)
    const video=input.kind==='video'
    const outputFile=video&&row.file&&join(media,mp4Of(row.file))
    const videoOutput=input.videoOutput??(outputFile&&existsSync(outputFile)?await probe(outputFile,'mov'):undefined)
    if(input.content)return {exact:true,content:sentContent(input),model:input.model,toolModel:input.toolModel,template:input.template,style:input.style,imageLabels:input.imageLabels,retryOf:input.retryOf,retryPlan:input.retryPlan,variantOf:input.variantOf,...(video&&{videoPrompt:videoPrompt(input.content),videoMode:input.videoMode??(supportsVideoMode(input.profile)?'reference':undefined),videoParams:input.videoParams,videoOutput,videoSources:input.videoSources,remoteId:row.remoteId,resumable:!!row.remoteId&&row.status==='failed'&&!input.remoteTerminal})}
    // 旧任务没有保存组装后的请求，只展示当时确实记录的素材和文字。
    const content=[]
    if(input.instruction)content.push({type:'input_text',text:input.instruction})
    for(const [label,refs] of [['角色图',input.role.refs],['参考图',input.action.refs]])if(refs.length){
      content.push({type:'input_text',text:label})
      for(const src of refs)content.push({type:'input_image',image_url:src})
    }
    if(input.action.prompt)content.push({type:'input_text',text:input.action.prompt})
    return {exact:false,content}
  })
  registerExport(app,db,media)
  function storeRef(bytes,format,created) {
    const file=`${randomUUID()}.${format}`;writeFileSync(join(media,file),bytes,{flag:'wx'});created.push(file);return `/media/${file}`
  }
  async function convertRefs(created){
    for(const file of created.filter(isGif)){created.push(mp4Of(file));await prepareGif(join(media,file))}
  }
  function discard(files){for(const file of files){rmSync(join(media,file),{force:true});discardThumb(file)}}
  function saveAsset(id,axis,name,prompt,refs,tags) {
    transaction(()=>{
      save.run(id,axis,name||null,prompt,JSON.stringify(refs),axis)
      if(tags!==undefined){
        clearTags.run(id)
        for(const tag of tags)addTag.run(id,tag)
      }
    })
  }
  // 一张文件对应一行；浏览器按所选顺序逐个上传，不让整批共用一个请求体大小限制。
  app.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_req,body,done)=>done(null,body))
  app.put('/api/import/actions/:id',async(req,reply)=>{
    const {id}=req.params
    if(!uuid.test(id) || !Buffer.isBuffer(req.body))throw invalid('请选择图片文件。')
    const values=req.query.tag,tags=cleanTags(values===undefined?[]:Array.isArray(values)?values:[values])
    const format=referenceFormat(req.body,'action')
    if(asset.get(id))throw invalid('此动作已存在。',409)
    const created=[]
    try{const refs=[storeRef(req.body,format,created)];if(format==='gif')await convertRefs(created)
      if(asset.get(id))throw invalid('此动作已存在。',409)
      saveAsset(id,'action',null,'',refs,tags)}
    catch(e){discard(created);throw e}
    revision++;return reply.code(204).send()
  })
  app.put('/api/assets/:axis/:id',async(req)=>{
    const {axis,id}=req.params,body=req.body
    if (!uuid.test(id) || !['role','action','style'].includes(axis) || !Array.isArray(body?.refs)) throw invalid('素材格式无效。')
    const name=typeof body.name==='string'?body.name.trim():'',prompt=typeof body.prompt==='string'?body.prompt.trim():''
    if(axis==='style' && !name)throw invalid('请填写画风名称。')
    if (!body.refs.length && (axis==='role' || !prompt)) throw invalid('角色需要参考图；动作和画风需要参考图或提示词。')
    const old=asset.get(id),existing=new Set(old?JSON.parse(old.refs):[]),created=[]
    if(old && old.axis!==axis)throw invalid('素材类型不匹配。')
    const tags=axis==='action' && body.tags!==undefined ? cleanTags(body.tags) : undefined
    try {
      const refs=body.refs.map(ref=>{
        if(existing.has(ref))return ref
        if(typeof ref!=='string'||!ref.startsWith('data:'))throw invalid('参考图格式无效。')
        const comma=ref.indexOf(',')
        if(comma<0||!ref.slice(0,comma).endsWith(';base64'))throw invalid('参考图编码无效。')
        const bytes=Buffer.from(ref.slice(comma+1),'base64'),format=referenceFormat(bytes,axis)
        return storeRef(bytes,format,created)
      })
      if(created.some(isGif)){
        // 排序不属于表单内容；只检查本次保存会覆盖的素材字段和标签。
        const previousTags=tags!==undefined&&storedTags.get(id).tags
        await convertRefs(created)
        if(JSON.stringify(asset.get(id))!==JSON.stringify(old)||(tags!==undefined&&storedTags.get(id).tags!==previousTags))
          throw invalid('转换期间素材已修改，请刷新后重试。',409)
      }
      saveAsset(id,axis,name,prompt,refs,tags)
      for(const src of refs)existing.delete(src)
    } catch(e){discard(created);throw e}
    revision++;cleanMedia(existing);return state()
  })
  function cleanMedia(candidates){
    if(!candidates.size)return
    // 任务持有当次实际用过的原图；修改或删除预设不会让历史图片失效。
    for(const {refs} of db.prepare('SELECT refs FROM assets').iterate())for(const src of JSON.parse(refs))candidates.delete(src)
    for(const {input} of db.prepare('SELECT input FROM jobs').iterate())for(const src of inputRefs(input))candidates.delete(src)
    for(const {file} of db.prepare('SELECT file FROM pictures').iterate())candidates.delete('/media/'+file)
    for(const src of candidates){
      const name=basename(src)
      if(src===`/media/${name}` && name!=='.' && name!=='..' && name)discard(isGif(name)?[name,mp4Of(name),editMp4Of(name)]:[name])
    }
  }
  app.delete('/api/assets/:axis/:id',async req=>{
    const {axis,id}=req.params,entry=asset.get(id)
    if(!entry || entry.axis!==axis)throw invalid('素材不存在。',404)
    if(axis==='style'){
      db.prepare('DELETE FROM assets WHERE id=?').run(id);revision++
      cleanMedia(new Set(JSON.parse(entry.refs)));return state()
    }
    const column=axis==='role'?'roleId':'actionId',where=`WHERE ${column}=?`
    const files=transaction(()=>{
      if(db.prepare(`SELECT 1 FROM jobs ${where} AND status IN ('queued','running','cancelling') LIMIT 1`).get(id))
        throw invalid('仍有排队或生成中的任务，请等任务结束后再删除。',409)
      const pictures=db.prepare(`SELECT file FROM pictures ${where}`).all(id)
      if(req.body?.pictureCount!==pictures.length)throw invalid('成图数量已变化，请核对后再次确认。',409)
      const candidates=new Set(JSON.parse(entry.refs))
      for(const {file} of pictures)candidates.add('/media/'+file)
      for(const {input} of db.prepare(`SELECT input FROM jobs ${where}`).iterate(id))
        for(const src of inputRefs(input))candidates.add(src)
      db.prepare(`DELETE FROM pictures ${where}`).run(id)
      db.prepare(`DELETE FROM jobs ${where}`).run(id)
      db.prepare('DELETE FROM assets WHERE id=?').run(id)
      return candidates
    })
    revision++;cleanMedia(files);return state()
  })
  function retrySource(id){
    const job=jobById.get(id)
    if(!job)throw invalid('原任务不存在。',404)
    if(job.status!=='failed' || latestId.get(job.roleId,job.actionId).id!==job.id)throw invalid('只可重试此格最近一次失败的任务；请刷新查看最新状态。',409)
    return job
  }
  app.post('/api/jobs/:id/retry',async(req,reply)=>{
    const rawAttempts=req.body?.maxAttempts===undefined?1:req.body.maxAttempts
    if(!Number.isSafeInteger(rawAttempts)||rawAttempts<1||rawAttempts>maxRetryAttempts)throw invalid(`重试次数必须是 1 到 ${maxRetryAttempts} 之间的整数。`)
    transaction(()=>{
      const job=retrySource(req.params.id),input=JSON.parse(job.input)
      if(!input.content)throw invalid('旧任务未保存完整请求，请使用当前素材调整后生成。',409)
      if(input.kind==='video'&&rawAttempts>1)throw invalid('视频任务暂不支持多次自动重试，请选择 1 次。')
      config(input.kind)
      const {remoteTerminal,retryPlan:_oldPlan,...snapshot}=input
      const {lastInsertRowid}=enqueue.run(job.roleId,job.actionId,JSON.stringify({...snapshot,retryOf:job.id,...(rawAttempts>1&&{retryPlan:{attempt:1,total:rawAttempts}})}))
      if(job.remoteId&&!remoteTerminal)setRemote.run(job.remoteId,lastInsertRowid)
    })
    revision++;startWorker();reply.code(202);return state()
  })
  app.post('/api/jobs',async(req,reply)=>{
    const {pairs,missingOnly}=req.body??{}
    if(!Array.isArray(pairs)||!pairs.length||typeof missingOnly!=='boolean')throw invalid('未选择有效的组合。')
    transaction(()=>{for(const pair of pairs){
      const {roleId,actionId}=pair??{}
      if(typeof roleId!=='string'||typeof actionId!=='string')throw invalid('组合无效。')
      const role=asset.get(roleId),action=asset.get(actionId)
      if(role?.axis!=='role'||action?.axis!=='action')throw invalid('角色或动作不存在。')
      if(pair.retryOf!==undefined){
        if(!Number.isSafeInteger(pair.retryOf))throw invalid('原任务编号无效。')
        const source=retrySource(pair.retryOf)
        if(source.roleId!==roleId || source.actionId!==actionId || missingOnly)throw invalid('重试必须对应原任务的格子。')
      }
      if(pair.variantOf!==undefined){
        const source=Number.isSafeInteger(pair.variantOf)&&jobById.get(pair.variantOf)
        if(!source||source.roleId!==roleId||source.actionId!==actionId||pair.retryOf!==undefined||missingOnly||typeof pair.template!=='string')throw invalid('调整版本必须对应原任务和本次确认的模板。')
      }else if(active.get(roleId,actionId) || (missingOnly && filled.get(roleId,actionId)))continue
      let style
      if(pair.styleId!=null){
        const row=typeof pair.styleId==='string' && asset.get(pair.styleId)
        if(row?.axis!=='style')throw invalid('画风预设已不存在，请重新打开生成设置。',409)
        style={id:row.id,name:row.name,prompt:row.prompt,refs:JSON.parse(row.refs)}
      }
      const sourceRole={prompt:role.prompt,refs:JSON.parse(role.refs)},sourceAction={prompt:action.prompt,refs:JSON.parse(action.refs)}
      const template=pair.template===undefined?initialTemplate(instruction,sourceRole,sourceAction,style):pair.template
      let compiled
      try{compiled=compileTemplate(template,sourceRole,sourceAction,style)}catch(e){throw invalid(e.message,400,'生成模板校验失败。')}
      if(pair.template!==undefined){
        const images=compiled.content.filter(p=>p.type==='input_image')
        if(!Array.isArray(pair.images)||images.length!==pair.images.length||images.some((p,i)=>p.image_url!==pair.images[i])||style?.name!==pair.styleName)
          throw invalid('参考素材已变化，请重新打开生成设置核对。',409)
      }
      const kind=usesVideo(compiled.content)?'video':'image',cfg=config(kind)
      const selectable=kind==='video'&&supportsVideoMode(cfg.profile)
      if(pair.videoMode!==undefined&&(!selectable||typeof pair.videoMode!=='string'||!Object.hasOwn(videoModes,pair.videoMode)))throw invalid('所选视频模式不适用于当前模型或参考素材。')
      enqueue.run(roleId,actionId,JSON.stringify({template,...compiled,...(style && {style:{id:style.id,name:style.name}}),imageBounds:cfg.imageBounds,retryOf:pair.retryOf,variantOf:pair.variantOf,
        ...(kind==='video'&&{kind,model:cfg.model,profile:cfg.profile,endpoint:cfg.endpoint,videoParams:videoParameters(selectable?pair.videoMode??'edit':undefined)}),...(selectable&&{videoMode:pair.videoMode??'edit'})}))
    }})
    revision++;startWorker();reply.code(202);return state()
  })
  app.delete('/api/pictures/:id',async(req)=>{
    const pic=db.prepare('SELECT file FROM pictures WHERE id=?').get(req.params.id)
    if(!pic)throw invalid('图片已不存在。',404)
    db.prepare('DELETE FROM pictures WHERE id=?').run(req.params.id);revision++;discard(isGif(pic.file)?[pic.file,mp4Of(pic.file)]:[pic.file]);return state()
  })
  app.addHook('onClose',async()=>{closing=true;for(const timer of cooldowns.values())clearTimeout(timer);cooldowns.clear();stopping.abort();await Promise.all(Array.from(running.values(),worker=>worker.task));await resizer.destroy();db.close()})
  return {app,resume(){
    // 已取到方舟任务号只续查；创建结果未知时不能安全地重复计费请求。
    db.exec("UPDATE jobs SET status='cancelled' WHERE status='cancelling'")
    db.exec("UPDATE jobs SET status='queued' WHERE status='running' AND remoteId IS NOT NULL")
    const reason='上次运行中断，未自动重试。'
    for(const {id} of db.prepare("UPDATE jobs SET status='failed',error=? WHERE status='running' RETURNING id").all(reason))
      app.log.error({jobId:id,reason},'generation.failed')
    startWorker()
  }}
}
