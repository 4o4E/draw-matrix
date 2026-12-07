import { useEffect, useState } from 'react'
import type { Part } from '../../server/composition.mjs'

export function RequestParts({content,imageLabels=[]}:{content:Part[];imageLabels?:string[]}){
  let image=0
  return <div className="context-input">{content.map((part,i)=>{
    if(part.type==='input_text')return <p key={i}>{part.text}</p>
    const label=imageLabels[image++]??`输入图 ${image}`
    return <a key={i} href={part.image_url} target="_blank" rel="noreferrer"><figure><img src={part.image_url} alt={label}/><figcaption>{label}</figcaption></figure></a>
  })}</div>
}
export type Context={exact:boolean;model?:string;toolModel?:string;template?:string;style?:{id:string;name:string};content:Part[];imageLabels?:string[];retryOf?:number}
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
    {context.template!==undefined && <><p className="record-style">画风：{context.style?.name??'未选用'}</p><details><summary>当时的模板原文</summary><pre>{context.template}</pre></details></>}
    {context.model && <p className="queue-summary">请求模型：{context.model}<br/>生图模型：{context.toolModel}</p>}
    <h3>{context.exact?'实际请求顺序':'旧任务仅保存了部分输入'}</h3><RequestParts content={context.content} imageLabels={context.imageLabels}/>
  </div>
}
