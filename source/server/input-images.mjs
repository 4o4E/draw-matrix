import { basename, extname, join } from 'node:path'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { ImageMagick, initializeImageMagick, MagickImageInfo, Orientation, ResourceLimits } from '@imagemagick/magick-wasm'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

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

export async function thumbnail({source,tmp}){
  const edge=360
  if(source.endsWith('.gif')){
    // 保留图帧时间与透明度，仅读一轮；不用为 Seedance 延长、补帧过的 MP4 生成展示图。
    const filter=`scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`
    await promisify(execFile)('ffmpeg',['-v','error','-nostdin','-y','-protocol_whitelist','file,pipe','-ignore_loop','1','-f','gif','-i',source,'-filter_complex_threads','1','-filter_complex',filter,'-fps_mode','passthrough','-loop','0','-f','gif',tmp],{windowsHide:true,timeout:120000})
  }else{
    ImageMagick.read(readFileSync(source),image=>{
      image.autoOrient()
      if(image.width>edge||image.height>edge)image.resize(edge,edge)
      image.strip();image.quality=82
      image.write('WEBP',bytes=>writeFileSync(tmp,bytes))
    })
  }
}
