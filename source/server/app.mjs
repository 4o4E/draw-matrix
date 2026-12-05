import Fastify from 'fastify'
import serveStatic from '@fastify/static'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { defaultConcurrency, defaultPrompt, generateImage, imageFormat, requestContent } from './newapi.mjs'
import { protect } from './access.mjs'

const invalid=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode})
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function createApp({directory,dist,config,loginToken,concurrency=defaultConcurrency,generate=generateImage}) {
  const app=Fastify({logger:false,bodyLimit:64*1024*1024})
  protect(app,loginToken)
  const media=join(directory,'media'); mkdirSync(media,{recursive:true})
  const promptFile=join(directory,'prompt.txt')
  let instruction=existsSync(promptFile)?readFileSync(promptFile,'utf8'):defaultPrompt
  const db=new DatabaseSync(join(directory,'matrix.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, axis TEXT NOT NULL, name TEXT, prompt TEXT NOT NULL, refs TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY, roleId TEXT NOT NULL REFERENCES assets, actionId TEXT NOT NULL REFERENCES assets,
      status TEXT NOT NULL, input TEXT NOT NULL, error TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS active_pair ON jobs(roleId,actionId) WHERE status IN ('queued','running');
    CREATE INDEX IF NOT EXISTS job_history ON jobs(roleId,actionId,id DESC);
    CREATE TABLE IF NOT EXISTS pictures(id TEXT PRIMARY KEY, roleId TEXT NOT NULL REFERENCES assets, actionId TEXT NOT NULL REFERENCES assets, file TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS picture_pair ON pictures(roleId,actionId);`)
  const asset=db.prepare('SELECT * FROM assets WHERE id=?'), allAssets=db.prepare('SELECT * FROM assets ORDER BY rowid')
  const save=db.prepare('INSERT INTO assets(id,axis,name,prompt,refs) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,prompt=excluded.prompt,refs=excluded.refs')
  const allPics=db.prepare("SELECT id,roleId,actionId,'/media/'||file AS src FROM pictures ORDER BY rowid")
  const lastJobs=db.prepare(`SELECT j.id,j.roleId,j.actionId,j.status,j.error FROM jobs j JOIN (SELECT max(id) AS id FROM jobs GROUP BY roleId,actionId) t ON t.id=j.id WHERE j.status!='done' ORDER BY j.id`)
  const recent=db.prepare("SELECT id,roleId,actionId,status,error FROM jobs WHERE status IN ('done','failed') ORDER BY id DESC LIMIT 20")
  const next=db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY id LIMIT 1"), mark=db.prepare('UPDATE jobs SET status=?,error=? WHERE id=?')
  const enqueue=db.prepare("INSERT INTO jobs(roleId,actionId,status,input) VALUES(?,?,'queued',?)")
  const jobContext=db.prepare('SELECT input FROM jobs WHERE id=?'),saveContext=db.prepare('UPDATE jobs SET input=? WHERE id=?')
  const active=db.prepare("SELECT 1 FROM jobs WHERE roleId=? AND actionId=? AND status IN ('queued','running')"), filled=db.prepare('SELECT 1 FROM pictures WHERE roleId=? AND actionId=? LIMIT 1')
  const record=db.prepare('INSERT INTO pictures(id,roleId,actionId,file) VALUES(?,?,?,?)')
  let revision=Date.now(), closing=false
  const running=new Set()
  function state() {
    const roles=[],actions=[]
    for (const {id,axis,name,prompt,refs} of allAssets.all()) (axis==='role'?roles:actions).push({id,...(name && {name}),prompt,refs:JSON.parse(refs)})
    return {revision,roles,actions,pictures:allPics.all(),jobs:lastJobs.all(),recent:recent.all(),instruction,defaultPrompt,concurrency}
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');try {const value=fn();db.exec('COMMIT');return value} catch(e){db.exec('ROLLBACK');throw e}
  }
  async function execute(job) {
      try {
        const cfg=config(),input=JSON.parse(job.input)
        let content=input.content
        if(!content){
          // 旧队列未保存完整请求，按该任务提交时的规则还原；不套用新的覆盖规则。
          content=requestContent({...input,action:{refs:input.action.refs}})
          if(input.action.prompt)content.push({type:'input_text',text:`动作要求：${input.action.prompt}`})
        }
        // 保存公开模型名和有序输入，与发往网关的内容共用来源；不存令牌或图片编码。
        saveContext.run(JSON.stringify({content,model:cfg.model,toolModel:cfg.toolModel}),job.id)
        const {bytes,format}=await generate(content,media,cfg)
        const id=randomUUID(),file=`${id}.${format}`
        writeFileSync(join(media,file),bytes,{flag:'wx'})
        try {transaction(()=>{record.run(id,job.roleId,job.actionId,file);mark.run('done',null,job.id)})} catch(e){unlinkSync(join(media,file));throw e}
      } catch(e) {
        // 上游可能已计费。一次点击最多发一次请求，超时或断流后保留失败状态。
        const reason=e.statusCode===503 || e.message?.startsWith('New API ') ? e.message : e.name==='TimeoutError' ? 'New API 超时，未自动重试。' : '生成未完成：请检查网关连接、TLS 证书和本机存储。未自动重试。'
        mark.run('failed',reason,job.id)
      }
      revision++
  }
  function startWorker() {
    while(!closing && running.size<concurrency) {
      const job=next.get();if(!job)break
      // 先领取再启动异步请求；每次完成只补空闲位置，同一格仍只有一个在途任务。
      mark.run('running',null,job.id);revision++
      const task=execute(job).finally(()=>{running.delete(task);startWorker()})
      running.add(task)
    }
  }
  app.setErrorHandler((e,_req,reply)=>{const status=e.statusCode||500;reply.code(status).send({error:status===500?'本机服务处理失败，请检查数据目录。':status===413?'本次上传超过 64 MiB，请减少参考图或缩小图片。':e.message})})
  app.register(serveStatic,{root:dist,index:'index.html',cacheControl:false})
  app.register(serveStatic,{root:media,prefix:'/media/',decorateReply:false,index:false,cacheControl:false})
  app.get('/api/health',async()=>({service:'draw-matrix',login:'required'}))
  app.put('/api/prompt',async req=>{
    const text=req.body?.instruction
    if(typeof text!=='string' || !text.trim())throw invalid('生成提示词不能为空。')
    writeFileSync(promptFile+'.tmp',text.trim(),'utf8');renameSync(promptFile+'.tmp',promptFile)
    instruction=text.trim();revision++;return state()
  })
  app.get('/api/state',async()=>state())
  app.get('/api/jobs/:id/context',async req=>{
    const row=jobContext.get(req.params.id)
    if(!row)throw invalid('任务不存在。',404)
    const input=JSON.parse(row.input)
    if(input.content)return {exact:true,content:input.content,model:input.model,toolModel:input.toolModel}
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
  app.put('/api/assets/:axis/:id',async(req)=>{
    const {axis,id}=req.params,body=req.body
    if (!uuid.test(id) || !['role','action'].includes(axis) || !Array.isArray(body?.refs)) throw invalid('素材格式无效。')
    const name=typeof body.name==='string'?body.name.trim():'',prompt=typeof body.prompt==='string'?body.prompt.trim():''
    if (!body.refs.length && (axis==='role' || !prompt)) throw invalid('角色需要参考图；动作需要参考图或提示词。')
    const old=asset.get(id),existing=new Set(old?JSON.parse(old.refs):[]),created=[]
    if(old && old.axis!==axis)throw invalid('素材类型不匹配。')
    try {
      const refs=body.refs.map(ref=>{
        if(existing.has(ref))return ref
        if(typeof ref!=='string')throw invalid('参考图格式无效。')
        const comma=ref.indexOf(','),header=ref.slice(0,comma)
        if(!/^data:image\/(png|jpeg|webp);base64$/.test(header))throw invalid('请选择 PNG、JPEG 或 WebP 图片。')
        const bytes=Buffer.from(ref.slice(comma+1),'base64'),format=imageFormat(bytes)
        if(!format || header!==`data:image/${format};base64`)throw invalid('参考图内容与格式不匹配。')
        const file=`${randomUUID()}.${format}`;writeFileSync(join(media,file),bytes,{flag:'wx'});created.push(file);return `/media/${file}`
      })
      save.run(id,axis,name||null,axis==='action'?prompt:'',JSON.stringify(refs))
    } catch(e){for(const file of created)unlinkSync(join(media,file));throw e}
    revision++;return state()
  })
  app.post('/api/jobs',async(req,reply)=>{
    const {pairs,missingOnly}=req.body??{}
    if(!Array.isArray(pairs)||!pairs.length||typeof missingOnly!=='boolean')throw invalid('未选择有效的组合。')
    config() // 缺少令牌时不创建付费任务，补填 .env 后可直接重试。
    transaction(()=>{for(const pair of pairs){
      const {roleId,actionId}=pair??{}
      if(typeof roleId!=='string'||typeof actionId!=='string')throw invalid('组合无效。')
      const role=asset.get(roleId),action=asset.get(actionId)
      if(role?.axis!=='role'||action?.axis!=='action')throw invalid('角色或动作不存在。')
      if(active.get(roleId,actionId) || (missingOnly && filled.get(roleId,actionId)))continue
      // 入队时确定唯一生效的提示词；编辑动作或共用提示词不改变已提交的组合。
      const content=requestContent({instruction,role:{refs:JSON.parse(role.refs)},action:{refs:JSON.parse(action.refs),prompt:action.prompt}})
      enqueue.run(roleId,actionId,JSON.stringify({content}))
    }})
    revision++;startWorker();reply.code(202);return state()
  })
  app.delete('/api/pictures/:id',async(req)=>{
    const pic=db.prepare('SELECT file FROM pictures WHERE id=?').get(req.params.id)
    if(!pic)throw invalid('图片已不存在。',404)
    db.prepare('DELETE FROM pictures WHERE id=?').run(req.params.id);revision++;unlinkSync(join(media,pic.file));return state()
  })
  app.addHook('onClose',async()=>{closing=true;await Promise.all(running);db.close()})
  return {app,resume(){db.prepare("UPDATE jobs SET status='failed',error='上次运行中断，未自动重试。' WHERE status='running'").run();startWorker()}}
}
