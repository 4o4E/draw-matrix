import {openAsBlob,createWriteStream} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join,basename,extname} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {errorEnvelope,gatewayError,readImageBounds} from './newapi.mjs'
import {probe,mp4Of,isGif} from './video-media.mjs'
import {invalid} from './http-errors.mjs'
const configError=message=>invalid(message,503)
export const videoProfile=env=>env.SEEDANCE_PROFILE?.trim()||(/2[-.]5/.test(env.SEEDANCE_MODEL)?(/flash/i.test(env.SEEDANCE_MODEL)?'2.5-flash':'2.5'):'2.0')
export const supportsVideoMode=profile=>profile==='2.5'||profile==='2.5-flash'
export function readVideoConfig(env){
  const key=env.SEEDANCE_API_KEY?.trim(),model=env.SEEDANCE_MODEL?.trim(),endpoint=(env.SEEDANCE_BASE_URL??'https://ark.cn-beijing.volces.com/api/v3').trim().replace(/\/+$/,'')
  if(!key||!model)throw configError('请配置 SEEDANCE_API_KEY 和 SEEDANCE_MODEL（模型 ID 或 ep- 接入点）。')
  if(!URL.canParse(endpoint)||new URL(endpoint).protocol!=='https:'||new URL(endpoint).search||new URL(endpoint).hash)throw configError('SEEDANCE_BASE_URL 必须为方舟 HTTPS API 基址（含 /api/v3）。')
  const profile=videoProfile(env)
  if(!['2.0','2.5','2.5-flash'].includes(profile))throw configError('SEEDANCE_PROFILE 应为 2.0、2.5 或 2.5-flash。')
  return {key,model,endpoint,profile,imageBounds:readImageBounds(env)}
}
// 方舟使用一段文字中的 图片N / 视频N 对应各类参考素材，而网页继续沿用动作图、角色图的统一编号。
export function videoPrompt(parts){let images=0,videos=0;return parts.map(p=>p.type==='input_text'?p.text:isGif(p.image_url)?`【视频${++videos}】`:`【图片${++images}】`).join('')}
const httpsUrl=url=>typeof url==='string'&&URL.canParse(url)&&new URL(url).protocol==='https:'
export function arkClient(cfg,parts,signal,request=fetch){
  const headers={Authorization:`Bearer ${cfg.key}`},root=cfg.endpoint+'/contents/generations/tasks'
  async function call(url,init,stage){
    const response=await request(url,{...init,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(120000)])})
    if(!response.ok)throw gatewayError(response,await errorEnvelope(response),`Seedance ${stage} HTTP ${response.status}`,cfg.key,parts)
    return response
  }
  return {
    async submit(media,{videoParams,videoSources}){
      const videoPath=src=>join(media,basename(videoSources?.[src]??mp4Of(src)))
      const refs=parts.filter(p=>p.type==='input_image'),videos=refs.filter(p=>isGif(p.image_url)),files=new Map(),seconds=new Map()
      const [maxImages,maxVideos,maxDuration]=cfg.profile==='2.5'?[30,10,30]:cfg.profile==='2.5-flash'?[10,5,30]:[9,3,15]
      if(videos.length>maxVideos||refs.length-videos.length>maxImages)throw Error(`Seedance ${cfg.profile} 每次最多 ${maxVideos} 段视频、${maxImages} 张参考图。`)
      let total=0
      for(const {image_url:src} of videos){if(!seconds.has(src))seconds.set(src,(await probe(videoPath(src),'mov')).seconds);total+=seconds.get(src)}
      if(total>maxDuration+0.001)throw Error(`Seedance ${cfg.profile} 参考视频合计 ${total.toFixed(2)} 秒，超过 ${maxDuration} 秒；请缩短或减少 GIF。`)
      const content=[{type:'text',text:videoPrompt(parts)}]
      for(const {image_url:src} of refs){
        const file=join(media,basename(src))
        if(isGif(src)){
          if(!files.has(src)){
            const form=new FormData();form.set('purpose','agent');form.set('file',await openAsBlob(videoPath(src),{type:'video/mp4'}),'reference.mp4');form.set('expire_at',String(Math.floor(Date.now()/1000)+25*3600))
            const uploaded=await (await call(cfg.endpoint+'/files',{method:'POST',headers,body:form},'参考视频上传')).json()
            let metadata=uploaded
            if(!httpsUrl(metadata.download_url)&&typeof uploaded.id==='string'&&/^[-\w]{1,160}$/.test(uploaded.id)){
              // 方舟上传回执可能仅有文件号；只查询同一文件，不重新上传或重复创建视频任务。
              const until=Date.now()+60_000
              for(;;){
                const response=await call(cfg.endpoint+'/files/'+encodeURIComponent(uploaded.id),{headers},'参考视频查询')
                metadata=await response.json()
                if(metadata.status==='failed')throw gatewayError(response,metadata,'Seedance 参考视频处理失败',cfg.key,parts)
                if(httpsUrl(metadata.download_url)||metadata.status!=='processing'||Date.now()>=until)break
                await delay(1500,undefined,{signal})
              }
            }
            if(!httpsUrl(metadata.download_url))throw Error('Seedance 方舟 Files API 未返回可用的临时下载 URL。本次没有创建生成任务。')
            files.set(src,metadata.download_url)
          }
          content.push({type:'video_url',role:'reference_video',video_url:{url:files.get(src)}})
        }else{
          const bytes=await readFile(file)
          content.push({type:'image_url',role:'reference_image',image_url:{url:`data:image/${extname(src).slice(1)};base64,${bytes.toString('base64')}`}})
        }
      }
      const body=JSON.stringify({model:cfg.model,content,...videoParams})
      if(Buffer.byteLength(body)>64*1024*1024)throw Error('Seedance 请求超过 64 MiB，请缩小或减少静态参考图。')
      const data=await (await call(root,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body},'创建任务')).json()
      if(typeof data.id!=='string'||!/^[-\w]{1,160}$/.test(data.id))throw Error('Seedance 未返回有效任务号；创建状态不确定，未自动重发。')
      return data.id
    },
    async download(id,path,pollMs){
      for(;;){
        const response=await call(root+'/'+encodeURIComponent(id),{headers},'查询任务'),data=await response.json()
        if(data.status==='succeeded'){
          if(!httpsUrl(data.content?.video_url))throw Error('Seedance 成功任务缺少原视频下载地址。')
          const output=await call(data.content.video_url,{},'下载成品')
          await pipeline(output.body,createWriteStream(path,{flags:'wx'}),{signal})
          return {resolution:data.resolution,seed:data.seed}
        }
        if(['failed','cancelled','expired'].includes(data.status))throw Object.assign(gatewayError(response,data,`Seedance 任务 ${data.status}`,cfg.key,parts),{terminal:true})
        if(!['queued','running'].includes(data.status))throw Error('Seedance 返回未知任务状态；保留任务号供继续查询。')
        await delay(pollMs,undefined,{signal})
      }
    }
  }
}
