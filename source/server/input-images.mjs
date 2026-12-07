import { basename, extname, join } from 'node:path'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { ImageMagick, initializeImageMagick, MagickImageInfo, Orientation, ResourceLimits } from '@imagemagick/magick-wasm'

// Piscina 在独立线程加载本模块。缩放串行以限制解码峰值，已送出的网关请求照常并行。
await initializeImageMagick(readFileSync(new URL(import.meta.resolve('@imagemagick/magick-wasm/magick.wasm'))))
ResourceLimits.memory=384n*1024n*1024n
ResourceLimits.disk=0n

export default function prepare({media,images,width,height}) {
  let replacements=null
  for(const [src,dest] of images){
    const file=join(media,basename(dest))
    if(!existsSync(file)){
      const bytes=readFileSync(join(media,basename(src)))
      try {
        const info=MagickImageInfo.create(bytes),rotated=info.orientation>=Orientation.LeftTop && info.orientation<=Orientation.LeftBottom
        const w=rotated?info.height:info.width,h=rotated?info.width:info.height
        if(w<=width && h<=height)continue
        ImageMagick.read(bytes,image=>{
          image.autoOrient()
          image.resize(Math.min(width,image.width),Math.min(height,image.height))
          image.write(extname(file).slice(1).toUpperCase(),data=>{
            try{writeFileSync(file+'.tmp',data);renameSync(file+'.tmp',file)}finally{rmSync(file+'.tmp',{force:true})}
          })
        })
      }catch(error){
        if(error.code)throw error
        throw new Error('输入图无法读取或缩放，请检查图片是否完整，或先降低原图像素尺寸。本次未发送到 New API。')
      }
    }
    ;(replacements??={})[src]=dest
  }
  return replacements
}
