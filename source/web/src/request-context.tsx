import { useEffect, useState } from 'react'
import { videoModes, type VideoMode, type VideoParameters, type Part } from '../../server/composition.mjs'
import {Dialog as PreviewDialog} from 'radix-ui'
import {ImageGallery,type GallerySlide} from './image-gallery'
import {thumb} from './thumb'

export function RequestParts({content,imageLabels=[],videoSources,videoPrompt}:{content:Part[];imageLabels?:string[];videoSources?:Record<string,string>;videoPrompt?:string}){
  const [selected,setSelected]=useState<number|null>(null),[root,setRoot]=useState<HTMLDivElement|null>(null)
  const slides:GallerySlide[]=[],tokens=new Map<string,number>()
  let images=0,videos=0
  for(const part of content)if(part.type==='input_image'){
    const src=part.image_url,gif=src.endsWith('.gif'),token=gif?`视频${++videos}`:`图片${++images}`
    tokens.set(`【${token}】`,slides.length)
    slides.push({src,alt:imageLabels[slides.length]??token,...(gif&&{videoSrc:videoSources?.[src]??src.slice(0,-4)+'.mp4'})})
  }
  function media(index:number,key:number){
    const {src,alt}=slides[index]
    return <button type="button" key={key} aria-label={`预览${alt}`} onClick={()=>setSelected(index)}><img src={thumb(src)} alt={alt} loading="lazy"/></button>
  }
  let ref=0
  return <><p className="context-input">{videoPrompt===undefined?content.map((p,i)=>p.type==='input_text'?p.text:media(ref++,i)):videoPrompt.split(/(【(?:图片|视频)[1-9]\d*】)/u).map((text,i)=>{
    const index=tokens.get(text)
    return index===undefined?text:media(index,i)
  })}</p>{selected!==null&&<PreviewDialog.Root open onOpenChange={open=>{if(!open)setSelected(null)}}><PreviewDialog.Portal>
    <PreviewDialog.Content className="reference-preview-shell" aria-describedby={undefined}>
      <PreviewDialog.Title className="sr-only">参考素材预览</PreviewDialog.Title><div ref={setRoot}/>
      {root&&<ImageGallery root={root} slides={slides} index={selected} preferVideo close={()=>setSelected(null)}/>}
    </PreviewDialog.Content>
  </PreviewDialog.Portal></PreviewDialog.Root>}</>
}
export function VideoRequestSpecs({params}:{params:VideoParameters}){
  return <p className="queue-summary"><strong>视频请求参数</strong><br/>
    分辨率：{params.resolution??'模型默认（720p 档）'}；比例：{params.ratio==='adaptive'?'自适应':params.ratio??'模型默认'}；时长：{params.duration===-1?'自动（-1）':params.duration!==undefined?`${params.duration} 秒`:'模型默认'}；帧率：模型决定；音频：{params.generate_audio?'开启':'关闭'}</p>
}
type VideoOutput={width:number;height:number;seconds:number;fps?:number;frames?:number;resolution?:string;seed?:number}
export type Context={exact:boolean;model?:string;toolModel?:string;template?:string;style?:{id:string;name:string};content:Part[];imageLabels?:string[];retryOf?:number;retryPlan?:{attempt:number;total:number};variantOf?:number;videoPrompt?:string;videoMode?:VideoMode;videoParams?:VideoParameters;videoOutput?:VideoOutput;videoSources?:Record<string,string>;remoteId?:string;resumable?:boolean}
export async function loadContext(jobId:number,signal?:AbortSignal):Promise<Context>{
  const r=await fetch(`/api/jobs/${jobId}/context`,{signal,cache:'no-store'}),data=await r.json()
  if(!r.ok)throw Error(data.error||`HTTP ${r.status}`)
  return data
}
export function RequestContext({jobId,status,onLoad}:{jobId:number;status?:string;onLoad?:(context:Context)=>void}){
  const [context,setContext]=useState<Context|null>(null),[error,setError]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){try{
      const data=await loadContext(jobId,controller.signal)
      if(!controller.signal.aborted){setContext(data);setError('');onLoad?.(data)}
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'无法读取上下文')}}
    void load();return()=>controller.abort()
  },[jobId,status,onLoad])
  if(error)return <p role="alert" className="job-error">{error}</p>
  if(!context)return <p role="status">正在读取上下文…</p>
  return <div className="request-record">
    {context.retryOf!==undefined && <p className="queue-summary">重试自任务 #{context.retryOf}{context.retryPlan && `（连续重试第 ${context.retryPlan.attempt} / ${context.retryPlan.total} 次）`}</p>}
    {context.variantOf!==undefined && <p className="queue-summary">调整自任务 #{context.variantOf}</p>}
    {context.model && <p className="queue-summary">请求模型：{context.model}{context.toolModel && <><br/>生图模型：{context.toolModel}</>}{context.remoteId && <><br/>方舟任务号：{context.remoteId}</>}</p>}
    {context.videoMode && <p className="queue-summary">视频模式：{videoModes[context.videoMode]}</p>}
    {context.videoParams?<VideoRequestSpecs params={context.videoParams}/>:context.videoPrompt && <p className="queue-summary">旧任务未保存完整视频请求参数。</p>}
    {context.videoOutput && <p className="queue-summary"><strong>实际成品（MP4）</strong><br/>{context.videoOutput.resolution && `${context.videoOutput.resolution} 档 · `}{context.videoOutput.width}×{context.videoOutput.height} · {Number(context.videoOutput.seconds.toFixed(3))} 秒{context.videoOutput.fps!==undefined && ` · ${Number(context.videoOutput.fps.toFixed(3))} fps`}{context.videoOutput.frames!==undefined && ` · ${context.videoOutput.frames} 帧`}{context.videoOutput.seed!==undefined && ` · 种子 ${context.videoOutput.seed}`}</p>}
    <h3>{!context.exact?'旧任务仅保存了部分输入':status==='queued'?'待发送内容':status==='cancelled'||status==='cancelling'?'任务提交时的输入':'实际请求顺序'}</h3><RequestParts content={context.content} imageLabels={context.imageLabels} videoSources={context.videoSources} videoPrompt={context.videoPrompt}/>
  </div>
}
