import {existsSync,mkdirSync,renameSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import Piscina from 'piscina'
import {invalid} from './http-errors.mjs'

// 缓存与原图库分目录；固定规格按版本隔离，不接受请求自定义尺寸或路径。
export function registerThumbnails(app,directory,media){
  const root=join(directory,'thumbs-v1'),pending=new Map()
  mkdirSync(root,{recursive:true})
  const pool=new Piscina({filename:new URL('./input-images.mjs',import.meta.url).href,minThreads:0,maxThreads:1,idleTimeout:60_000})
  const nameOf=file=>file+(file.endsWith('.gif')?'.gif':'.webp')
  app.get('/thumb/v1/:file',async(req,reply)=>{
    const {file}=req.params
    if(!/^[\w-]+\.(?:png|jpe?g|webp|gif)$/.test(file))throw invalid('无此缩略图。',404)
    const source=join(media,file),name=nameOf(file),dest=join(root,name)
    if(!existsSync(source))throw invalid('原图不存在。',404)
    if(!existsSync(dest)){
      if(!pending.has(file)){
        const tmp=dest+'.tmp'
        const build=pool.run({source,tmp},{name:'thumbnail'}).then(()=>{
          if(!existsSync(source))throw invalid('原图已删除。',404)
          renameSync(tmp,dest)
        }).finally(()=>{pending.delete(file);rmSync(tmp,{force:true})})
        pending.set(file,build)
      }
      await pending.get(file)
    }
    return reply.sendFile(name,root,{cacheControl:false})
  })
  app.addHook('onClose',()=>pool.destroy())
  return file=>rmSync(join(root,nameOf(file)),{force:true})
}
