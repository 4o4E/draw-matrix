import { useEffect, useState } from 'react'
import { videoModes, type VideoMode, type VideoParameters, type Part } from '../../server/composition.mjs'

export function RequestParts({content,imageLabels=[],videoSources,videoPrompt}:{content:Part[];imageLabels?:string[];videoSources?:Record<string,string>;videoPrompt?:string}){
  let ref=0
  function media(src:string,key:number,label:string|undefined){
    const gif=src.endsWith('.gif'),href=videoSources?.[src]??(gif?src.slice(0,-4)+'.mp4':src)
    return <a key={key} href={href} target="_blank" rel="noreferrer"><img src={src} alt={label??(gif?'参考视频':'参考图')}/></a>
  }
  if(videoPrompt===undefined)return <p className="context-input">{content.map((p,i)=>p.type==='input_text'?p.text:media(p.image_url,i,imageLabels[ref++]))}</p>

  // 方舟对图片和视频分别编号，每次引用都在原句的位置显示当次发送的素材。
  const refs=new Map<string,{src:string;label:string}>()
  let images=0,videos=0
  for(const p of content)if(p.type==='input_image'){
    const kind=p.image_url.endsWith('.gif')?`视频${++videos}`:`图片${++images}`
    refs.set(`【${kind}】`,{src:p.image_url,label:imageLabels[ref++]??kind})
  }
  return <p className="context-input">{videoPrompt.split(/(【(?:图片|视频)[1-9]\d*】)/u).map((text,i)=>{
    const item=refs.get(text)
    return item?media(item.src,i,item.label):text
  })}</p>
}
export function VideoRequestSpecs({params}:{params:VideoParameters}){
  return <p className="queue-summary"><strong>视频请求参数</strong><br/>
    分辨率：{params.resolution??'模型默认（720p 档）'}；比例：{params.ratio==='adaptive'?'自适应':params.ratio??'模型默认'}；时长：{params.duration===-1?'自动（-1）':params.duration!==undefined?`${params.duration} 秒`:'模型默认'}；帧率：模型决定；音频：{params.generate_audio?'开启':'关闭'}</p>
}
type VideoOutput={width:number;height:number;seconds:number;fps?:number;frames?:number;resolution?:string;seed?:number}
export type Context={exact:boolean;model?:string;toolModel?:string;template?:string;style?:{id:string;name:string};content:Part[];imageLabels?:string[];retryOf?:number;videoPrompt?:string;videoMode?:VideoMode;videoParams?:VideoParameters;videoOutput?:VideoOutput;videoSources?:Record<string,string>;remoteId?:string;resumable?:boolean}
export function RequestContext({jobId,status,onLoad}:{jobId:number;status?:string;onLoad?:(context:Context)=>void}){
  const [context,setContext]=useState<Context|null>(null),[error,setError]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){try{
      const r=await fetch(`/api/jobs/${jobId}/context`,{signal:controller.signal,cache:'no-store'}),data=await r.json()
      if(!r.ok)throw Error(data.error||`HTTP ${r.status}`)
      if(!controller.signal.aborted){setContext(data);setError('');onLoad?.(data)}
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'无法读取上下文')}}
    void load();return()=>controller.abort()
  },[jobId,status,onLoad])
  if(error)return <p role="alert" className="job-error">{error}</p>
  if(!context)return <p role="status">正在读取上下文…</p>
  return <div className="request-record">
    {context.retryOf!==undefined && <p className="queue-summary">重试自任务 #{context.retryOf}</p>}
    {context.model && <p className="queue-summary">请求模型：{context.model}{context.toolModel && <><br/>生图模型：{context.toolModel}</>}{context.remoteId && <><br/>方舟任务号：{context.remoteId}</>}</p>}
    {context.videoMode && <p className="queue-summary">视频模式：{videoModes[context.videoMode]}</p>}
    {context.videoParams?<VideoRequestSpecs params={context.videoParams}/>:context.videoPrompt && <p className="queue-summary">旧任务未保存完整视频请求参数。</p>}
    {context.videoOutput && <p className="queue-summary"><strong>实际成品（MP4）</strong><br/>{context.videoOutput.resolution && `${context.videoOutput.resolution} 档 · `}{context.videoOutput.width}×{context.videoOutput.height} · {Number(context.videoOutput.seconds.toFixed(3))} 秒{context.videoOutput.fps!==undefined && ` · ${Number(context.videoOutput.fps.toFixed(3))} fps`}{context.videoOutput.frames!==undefined && ` · ${context.videoOutput.frames} 帧`}{context.videoOutput.seed!==undefined && ` · 种子 ${context.videoOutput.seed}`}</p>}
    <h3>{context.exact?'实际请求顺序':'旧任务仅保存了部分输入'}</h3><RequestParts content={context.content} imageLabels={context.imageLabels} videoSources={context.videoSources} videoPrompt={context.videoPrompt}/>
  </div>
}
