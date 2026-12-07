import { createReadStream } from 'node:fs'
import { extname, join } from 'node:path'
import yazl from 'yazl'
import { imageFormat } from './newapi.mjs'
import {isGif,mp4Of} from './video-media.mjs'

const bad=message=>Object.assign(new Error(message),{statusCode:400})

export function cleanTags(values) {
  if(!Array.isArray(values) || values.some(t=>typeof t!=='string'))throw bad('标签必须是文字列表。')
  return [...new Set(values.map(t=>t.trim()).filter(Boolean))]
}

export function staticFormat(bytes) {
  const format=imageFormat(bytes)
  if(!format)throw bad('只接受静态 PNG、JPEG 或 WebP，不支持 GIF 等格式。')
  if(format==='jpeg')return format
  const png=format==='png'
  // 按容器块边界读取：压缩像素中的 acTL 或 ANIM 字节并不代表动图。
  for(let i=png?8:12;i<bytes.length;){
    const header=png?12:8
    if(i+header>bytes.length)throw bad('图片文件不完整。')
    const length=png?bytes.readUInt32BE(i):bytes.readUInt32LE(i+4)
    const start=i+(png?4:0),chunk=bytes.toString('latin1',start,start+4)
    const next=i+header+length+(png?0:length%2)
    if(next>bytes.length)throw bad('图片文件不完整。')
    if(png ? ['acTL','fcTL','fdAT'].includes(chunk) : chunk==='ANIM'||chunk==='ANMF'||(chunk==='VP8X' && length>0 && (bytes[i+8]&2)))throw bad('不支持动图，请使用静态图片。')
    if(png && chunk==='IEND')break
    i=next
  }
  return format
}

export function referenceFormat(bytes,axis){
  if(axis==='action' && bytes.length>=13 && /^GIF8[79]a$/.test(bytes.toString('ascii',0,6)) && bytes.readUInt16LE(6) && bytes.readUInt16LE(8))return 'gif'
  return staticFormat(bytes)
}

function safeName(text) {
  return Array.from(text.toWellFormed().replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'_')).slice(0,48).join('').replace(/[. ]+$/,'')
}

export function registerExport(app,db,media) {
  const roleName=db.prepare("SELECT coalesce(nullif(a.name,''),'角色 '||(SELECT count(*) FROM assets WHERE axis='role' AND rowid<=a.rowid)) AS name FROM assets a WHERE a.axis='role' AND a.id=?")
  const images=db.prepare(`WITH actions AS (
    SELECT id,name,row_number() OVER (ORDER BY rowid) AS ordinal FROM assets WHERE axis='action'
  ), versions AS (
    SELECT a.ordinal,a.name,p.file,row_number() OVER (PARTITION BY a.id ORDER BY p.rowid) AS version,
      max(p.rowid) OVER (PARTITION BY a.id) AS newest,p.rowid AS seq
    FROM pictures p JOIN actions a ON a.id=p.actionId WHERE p.roleId=? AND
      (? IS NULL OR EXISTS(SELECT 1 FROM action_tags t WHERE t.actionId=a.id AND t.tag=?)) AND
      (?=0 OR NOT EXISTS(SELECT 1 FROM action_tags t WHERE t.actionId=a.id))
  ) SELECT * FROM versions WHERE ?=1 OR seq=newest ORDER BY ordinal,version`)
  app.get('/api/roles/:id/export.zip',async(req,reply)=>{
    const role=roleName.get(req.params.id)
    if(!role)throw Object.assign(new Error('角色不存在。'),{statusCode:404})
    const {tag=null,untagged,history}=req.query
    if((tag!==null && typeof tag!=='string') || (untagged && tag!==null))throw bad('导出分组无效。')
    const rows=images.all(req.params.id,tag,tag,Number(untagged==='1'),Number(history==='1'))
    if(!rows.length)throw bad('当前分组下该角色没有可导出的成图。')
    const zip=new yazl.ZipFile(),out=zip.outputStream
    let current
    out.once('close',()=>current?.destroy());zip.on('error',error=>out.destroy(error))
    for(const {ordinal,name,file,version} of rows){
      const base=String(ordinal).padStart(4,'0')+'-'+(safeName(name||'')||`动作 ${ordinal}`)
      for(const entry of isGif(file)?[file,mp4Of(file)]:[file])zip.addReadStreamLazy(`${base}/${String(version).padStart(3,'0')}${extname(entry)}`,{compress:false},cb=>{
        current=createReadStream(join(media,entry));current.on('error',error=>out.destroy(error));cb(null,current)
      })
    }
    zip.end()
    const filename=encodeURIComponent('成图-'+safeName(role.name)+'.zip').replace(/'/g,'%27')
    return reply.type('application/zip').header('Content-Disposition',`attachment; filename="pictures.zip"; filename*=UTF-8''${filename}`).send(out)
  })
}
