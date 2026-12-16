import { useLayoutEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { compileTemplate, defaultActionInstruction, initialTemplate, usesVideo, videoModes, videoParameters, type VideoMode } from '../../server/composition.mjs'
import { RequestParts, VideoRequestSpecs } from './request-context'
import {thumb} from './thumb'
import type { Asset, Pair } from './matrix'

export type GenerationInput={roleId:string;actionId:string;template:string;images:string[];styleId?:string;styleName?:string;videoMode?:VideoMode}
function Reference({title,asset,prompt,insert}:{title:string;asset:Asset;prompt:string;insert:(text:string)=>void}){
  const [message,setMessage]=useState('')
  return <section className="reference-group"><h3>{title}</h3>{prompt && <><div className="prompt-source"><span>{title}提示词</span><Button type="button" size="icon-xs" variant="ghost" aria-label={`复制${title}提示词`} onClick={async()=>{try{await navigator.clipboard.writeText(prompt);setMessage('已复制')}catch{setMessage('请选中文字复制')}}}><Copy/></Button><small role="status">{message}</small></div><p className="select-text">{prompt}</p></>}
    <div className="reference-tiles">{asset.refs.map((src,i)=>{const label=`${title}图${i+1}`;return <button key={i} type="button" aria-label={`插入${label}`} title={`插入 {{${label}}}`} onClick={()=>insert(`{{${label}}}`)}><img src={thumb(src)} alt="" loading="lazy"/><span>{label}</span></button>})}</div></section>
}
export type RetrySeed={id:number;template?:string;styleId?:string;videoMode?:VideoMode}
export function GenerationSettings({pairs,title,styles,instruction,labels,busy,error,submit,close,seed,videoModesEnabled,append}:{append?:boolean;pairs:Pair[];title:string;styles:Asset[];instruction:string;labels:ReadonlyMap<string,string>;busy:boolean;error:string;submit:(inputs:GenerationInput[])=>void;close:()=>void;seed?:RetrySeed;videoModesEnabled:boolean}){
  const [index,setIndex]=useState(0),[style,setStyle]=useState<Asset|undefined>(()=>styles.find(s=>s.id===seed?.styleId)),[drafts,setDrafts]=useState<Partial<Record<number,string>>>(()=>seed?.template!==undefined?{0:seed.template}:{}),[problem,setProblem]=useState('')
  const [modes,setModes]=useState<Partial<Record<number,VideoMode>>>(()=>seed?.videoMode?{0:seed.videoMode}:{})
  const editor=useRef<HTMLTextAreaElement>(null),caret=useRef<number|null>(null)
  const {role,action}=pairs[index],titleOf=(p:Pair)=>`${labels.get(p.role.id)} · ${labels.get(p.action.id)}`
  const valueFor=(i:number)=>drafts[i]??initialTemplate(instruction,pairs[i].role,pairs[i].action,style)
  const template=valueFor(index),update=(text:string)=>{setDrafts(old=>({...old,[index]:text}));setProblem('')}
  useLayoutEffect(()=>{if(caret.current!==null){editor.current?.focus();editor.current?.setSelectionRange(caret.current,caret.current);caret.current=null}},[drafts])
  function insert(text:string){const el=editor.current!;caret.current=el.selectionStart+text.length;update(template.slice(0,el.selectionStart)+text+template.slice(el.selectionEnd))}
  function choose(id:string){
    if(Object.keys(drafts).length && !window.confirm('切换画风会重新带入各格的模板，放弃本次手动修改？'))return
    setStyle(styles.find(s=>s.id===id));setDrafts({});setProblem('')
  }
  let preview,invalid='';try{preview=compileTemplate(template,role,action,style)}catch(e){invalid=(e as Error).message}
  function confirm(){const inputs:GenerationInput[]=[]
    for(let i=0;i<pairs.length;i++){
      const {role,action}=pairs[i],template=valueFor(i)
      try{const {content}=compileTemplate(template,role,action,style);inputs.push({roleId:role.id,actionId:action.id,template,images:content.flatMap(p=>p.type==='input_image'?[p.image_url]:[]),...(style && {styleId:style.id,styleName:style.name}),...(videoModesEnabled && usesVideo(content) && {videoMode:modes[i]??'edit'})})}
      catch(e){setIndex(i);setProblem(`${titleOf(pairs[i])}：${(e as Error).message}`);return}
    }
    submit(inputs)
  }
  return <><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{pairs.length===1?titleOf(pairs[0]):`共 ${pairs.length} 格，画风应用到整批，可切换查看和修改每格模板。`}</DialogDescription></DialogHeader>
    <div className="generation-options"><label>画风预设<select value={style?.id??''} onChange={e=>choose(e.target.value)}><option value="">不使用画风预设</option>{styles.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      {videoModesEnabled && preview && usesVideo(preview.content) && <label>视频模式<select value={modes[index]??'edit'} onChange={e=>setModes({...modes,[index]:e.target.value as VideoMode})}>{Object.entries(videoModes).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label>}
      {pairs.length>1 && <label>当前组合<select value={index} onChange={e=>{setIndex(Number(e.target.value));setProblem('')}}>{pairs.map((p,i)=><option key={i} value={i}>{titleOf(p)}</option>)}</select></label>}</div>
    {preview && usesVideo(preview.content) && <VideoRequestSpecs params={videoParameters(videoModesEnabled?modes[index]??'edit':undefined)}/>}
    <div className="composer-layout"><div className="template-column"><label htmlFor="generation-template">生成模板</label><Textarea ref={editor} id="generation-template" value={template} spellCheck={false} onChange={e=>update(e.target.value)}/>
      {pairs.length>1 && <Button variant="outline" size="sm" onClick={()=>{setDrafts(Object.fromEntries(pairs.map((_,i)=>[i,template])));setProblem('')}}>将当前模板应用到整批</Button>}
      <h3>发送预览</h3>{invalid?<p role="alert" className="job-error">{invalid}</p>:preview && <RequestParts {...preview}/>}</div>
      <aside aria-label="参考素材" className="composer-references"><Reference key={role.id} title="角色" asset={role} prompt={role.prompt} insert={insert}/><Reference key={action.id} title="动作" asset={action} prompt={action.prompt||defaultActionInstruction(instruction,action.refs)} insert={insert}/>{style && <Reference key={style.id} title="画风" asset={style} prompt={style.prompt} insert={insert}/>}</aside></div>
    {(error||problem) && <p role="alert" className="job-error">{error||problem}</p>}<DialogFooter><Button variant="outline" disabled={busy} onClick={close}>取消</Button><Button disabled={busy||!!invalid} onClick={confirm}>确认{append?'追加':'生成'} {pairs.length} 张</Button></DialogFooter></>
}
