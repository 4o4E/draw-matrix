import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync,renameSync,rmSync} from 'node:fs'
import {join,basename} from 'node:path'
import {invalid as bad} from './http-errors.mjs'
const exec=promisify(execFile)
export const mp4Of=path=>path.slice(0,-4)+'.mp4'
export const editMp4Of=src=>src.slice(0,-4)+'-4s.mp4'
export const isGif=path=>path.endsWith('.gif')

async function tool(binary,args,signal){
  try{return (await exec(binary,['-v','error',...args],{windowsHide:true,timeout:120_000,maxBuffer:64*1024,signal})).stdout}
  catch(e){if(e.code==='ENOENT')throw bad(`请安装 ${binary} 并加入服务的 PATH。`,503);throw bad(`视频处理失败（${binary}）：文件损坏、格式不受支持或转换超时。`)}
}
export async function probe(file,format){
  const fields=format==='mov'?'width,height,duration,avg_frame_rate,nb_frames':'width,height'
  const json=await tool('ffprobe',['-protocol_whitelist','file,pipe','-f',format,...(format==='gif'?['-ignore_loop','1']:[]),'-select_streams','v:0','-show_entries',`stream=${fields}:format=duration`,'-of','json',file])
  const {streams:[stream],format:info}=JSON.parse(json),seconds=Number(stream?.duration??info.duration)
  if(!stream?.width||!stream.height||!(seconds>0))throw bad('视频处理失败：无法读取画面尺寸或时长。')
  const [num,den]=(stream.avg_frame_rate??'').split('/').map(Number),fps=num/den,frames=Number(stream.nb_frames)
  return {width:stream.width,height:stream.height,seconds,...(Number.isFinite(fps)&&fps>0&&{fps}),...(frames>0&&{frames})}
}
// 各上传共用转码槽，避免批量导入把 CPU 和解码内存按并发请求数放大。
let tail=Promise.resolve()
function serialized(fn){const result=tail.then(fn);tail=result.catch(()=>{});return result}
async function encodeGif(file,destination,minimum){
  const {width,height,seconds}=await probe(file,'gif'),ratio=width/height
  if(seconds>30)throw bad('动作 GIF 单次播放超过 30 秒，请先剪辑。')
  if(ratio<0.4||ratio>2.5)throw bad('动作 GIF 的宽高比须在 0.4 到 2.5 之间。')
  if(width*height>32_000_000)throw bad('动作 GIF 单帧像素过大，请先缩小。')
  const scale=Math.min(Math.max(1,Math.sqrt(408000/(width*height)),300/Math.min(width,height)),1280/Math.max(width,height)),even=n=>Math.ceil(n*scale/2)*2
  await tool('ffmpeg',['-nostdin','-y','-protocol_whitelist','file,pipe','-stream_loop',seconds<minimum?'-1':'0','-ignore_loop','1','-f','gif','-i',file,'-an','-t',String(Math.max(minimum,seconds)),'-vf',`fps=24,scale=${even(width)}:${even(height)}:flags=lanczos,setsar=1,format=yuv420p`,'-threads','2','-c:v','libx264','-preset','veryfast','-movflags','+faststart',destination])
}
export const prepareGif=file=>serialized(()=>encodeGif(file,mp4Of(file),2))
// 旧任务和参考模式继续使用原 MP4；编辑用的短片从原 GIF 循环，避免在两秒片段的截断处跳帧。
export async function editVideoSources(media,content){
  const sources={}
  for(const src of new Set(content.filter(p=>p.type==='input_image'&&isGif(p.image_url)).map(p=>p.image_url))){
    const file=join(media,basename(src)),dest=editMp4Of(file)
    if(!existsSync(dest)){
      if((await probe(mp4Of(file),'mov')).seconds>=4)continue
      await serialized(async()=>{
        if(existsSync(dest))return
        const tmp=dest+'.tmp.mp4'
        try{await encodeGif(file,tmp,4);renameSync(tmp,dest)}finally{rmSync(tmp,{force:true})}
      })
    }
    sources[src]=editMp4Of(src)
  }
  return sources
}
export function previewGif(video,gif,signal){return serialized(async()=>{
  signal?.throwIfAborted()
  const info=await probe(video,'mov'),end=Math.max(1,Math.round(info.seconds*100))
  // GIF 的时间单位是 10 ms。按原时间戳取整，只丢弃落在同一刻度上的帧，不把低帧率或变帧率视频补成 100 fps。
  const filter=`setpts=PTS-STARTPTS,settb=1/100,select='lt(pts,${end})*(isnan(prev_selected_pts)+gt(pts,prev_selected_pts))',scale='min(480,iw)':-2,split[a][b];[a]palettegen[p];[b][p]paletteuse`
  await tool('ffmpeg',['-nostdin','-y','-protocol_whitelist','file,pipe','-f','mov','-i',video,'-an','-filter_complex_threads','1','-filter_complex',filter,'-fps_mode','passthrough','-enc_time_base','1:100','-loop','0','-threads','1',gif],signal)
  return info
})}
