import { useCallback, useEffect, useRef, useState } from 'react'
import { Trash2, Upload, X } from 'lucide-react'
import { DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { FieldGroup, Field, FieldLabel, FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { axisName, type Asset, type AssetKind } from './matrix'
import { defaultActionInstruction } from '../../server/composition.mjs'
import {imageFormat} from '../../server/image-format.mjs'
import {thumb} from './thumb'

import { imageTypes, actionTypes, parseTags, TagField } from './library-tools'

async function pictureData(file:File,action:boolean):Promise<string>{
  const format=imageFormat(new Uint8Array(await file.slice(0,24).arrayBuffer()))
  if(!format||(!action&&format==='gif'))throw Error(action?'请选择静态 PNG、JPEG、WebP 或 GIF。':'请选择静态 PNG、JPEG 或 WebP。')
  const type=`image/${format}`
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(new Error('无法读取所选图片。'))
    reader.onload=()=>resolve(reader.result as string)
    reader.readAsDataURL(file.type===type?file:file.slice(0,file.size,type))
  })
}

type Removal={label:string;pictureCount:number;active:boolean;submit:()=>Promise<void>}

export function AssetForm({ axis, asset, knownTags, initialTag, instruction, save, removal, close }: { axis: AssetKind; asset?: Asset; knownTags:string[]; initialTag:string; instruction: string; save: (asset: Asset) => Promise<void>; removal?:Removal; close: () => void }) {
  const [confirming,setConfirming]=useState(false)
  const [tags,setTags]=useState(asset ? (asset.tags??[]).join('，') : initialTag)
  const [name, setName] = useState(asset?.name ?? '')
  const [promptDraft, setPromptDraft] = useState<string | undefined>(asset?.prompt || undefined)
  const [refs, setRefs] = useState(asset?.refs ?? [])
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [saving,setSaving]=useState(false)
  const [dragging,setDragging]=useState(false)
  const zone=useRef<HTMLDivElement>(null),picker=useRef<HTMLInputElement>(null)
  const imports=useRef(Promise.resolve())
  const noun=axisName[axis]
  const role = axis === 'role', action=axis==='action', style=axis==='style'
  const formats=action?actionTypes:imageTypes
  const append=useCallback((files:File[])=>{
    if(!files.length || saving)return
    setReading(true)
    // 连续粘贴、拖入时按操作顺序追加，而不是按文件读取完成的顺序。
    const batch=imports.current.then(async()=>{
      setError('')
      try{
        const images=await Promise.all(files.map(file=>pictureData(file,action)))
        setRefs(current=>[...current,...images])
      }catch(issue){setError(issue instanceof Error?issue.message:'读取图片失败。')}
    })
    imports.current=batch
    void batch.then(()=>{if(imports.current===batch)setReading(false)})
  },[saving,action])
  useEffect(()=>{
    // 新建时遮罩和弹窗都接收文件；编辑时只在图片区接收，关闭即撤销监听。
    const inScope=(e:Event)=>!asset || (e.target instanceof Node && zone.current?.contains(e.target))
    const fileDrag=(e:DragEvent)=>inScope(e) && e.dataTransfer?.types.includes('Files')
    const listeners=new AbortController(),opts={capture:true,signal:listeners.signal}
    let depth=0
    const reset=()=>{depth=0;setDragging(false)}
    window.addEventListener('dragenter',e=>{if(fileDrag(e)){e.preventDefault();depth++;setDragging(true)}},opts)
    window.addEventListener('dragover',e=>{if(fileDrag(e)){e.preventDefault();e.dataTransfer!.dropEffect=saving?'none':'copy'}},opts)
    window.addEventListener('dragleave',e=>{if(fileDrag(e) && --depth<=0)reset()},opts)
    window.addEventListener('drop',e=>{
      if(!fileDrag(e))return
      e.preventDefault();reset();append(Array.from(e.dataTransfer!.files))
    },opts)
    window.addEventListener('dragend',reset,opts)
    window.addEventListener('blur',reset,{signal:listeners.signal})
    window.addEventListener('paste',e=>{
      const data=e.clipboardData
      if(!data || !inScope(e))return
      if(data.types.includes('text/plain') && e.target instanceof HTMLElement && (e.target.matches('input:not([type=file]),textarea') || e.target.isContentEditable))return
      const files=Array.from(data.files)
      if(files.length){e.preventDefault();append(files)}
    },opts)
    return ()=>listeners.abort()
  },[asset,append,saving])
  // 显示当前素材对应的默认词，但只保存显式覆盖。
  const inherited=action?defaultActionInstruction(instruction,refs):instruction
  const prompt = promptDraft?.trim() ?? ''
  const override = action && prompt === inherited ? '' : prompt
  const valid = (!style||!!name.trim()) && (refs.length>0 || (!role && !!override))
  if(confirming && removal)return <>
    <DialogHeader><DialogTitle>删除{noun}「{removal.label}」？</DialogTitle><DialogDescription>
      {style?'此画风将从预设列表移除。已有成图和已提交任务仍保留当时的画风、原图和模板。':`将永久删除${role?'整列':'整行'}素材、${removal.pictureCount} 张成图和关联任务记录，包含所有分组和历史版本。此操作无法撤销。`}
    </DialogDescription></DialogHeader>
    {removal.active && <p role="status">仍有任务排队或生成中，结束后才能删除。</p>}
    {error && <FieldError role="alert">{error}</FieldError>}
    <DialogFooter><Button autoFocus variant="outline" disabled={saving} onClick={()=>{setConfirming(false);setError('')}}>返回编辑</Button>
      <Button variant="destructive" disabled={saving||removal.active} onClick={async()=>{
        setSaving(true);setError('')
        try{await removal.submit()}catch(e){setError(e instanceof Error?e.message:'删除失败')}finally{setSaving(false)}
      }}>{saving?'删除中…':'确认删除'}</Button></DialogFooter>
  </>
  return <form className="flex flex-col gap-5" onSubmit={async event => {
    event.preventDefault(); if(!valid || reading || saving)return
    setSaving(true);setError('')
    try {await save({id:asset?.id ?? crypto.randomUUID(), ...(name.trim() && {name:name.trim()}), prompt:override, refs,...(action && {tags:parseTags(tags)})})}
    catch(e){setError(e instanceof Error?e.message:'保存失败')}
    finally{setSaving(false)}
  }}>
    <DialogHeader><DialogTitle>{asset ? '编辑' : '添加'}{noun}</DialogTitle><DialogDescription>{role ? '同一角色可以有多张形象参考图。' : style?'可保存多张画风图和一段提示词，供生成时选用。':'没有参考图时，需要填写动作自己的提示词。'}</DialogDescription></DialogHeader>
    <FieldGroup>
      <Field data-invalid={!!error}><FieldLabel id="refs-label" htmlFor="ref-files">{noun}参考图</FieldLabel>
        <div ref={zone} className="upload" role="group" aria-labelledby="refs-label" aria-describedby="ref-hint" tabIndex={0} data-dragging={dragging || undefined}>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={()=>picker.current?.click()}><Upload data-icon="inline-start"/>选择图片</Button>
          <span id="ref-hint" className="upload-hint">{reading?'正在读取图片…':dragging?`松开以添加${noun}参考图`:asset?'拖到这里，或粘贴图片':'拖到窗口任意处，或粘贴图片'}</span>
          <kbd className="paste-key">Ctrl / ⌘ + V</kbd>
          <input ref={picker} id="ref-files" hidden type="file" accept={formats} multiple disabled={saving} aria-invalid={!!error} onChange={e=>{append(Array.from(e.target.files ?? []));setError('');e.target.value=''}}/>
        </div>
        {!!refs.length && <div className="form-thumbs">{refs.map((src,i)=><div className="relative" key={i}><img alt={`参考图 ${i+1}`} src={thumb(src)} loading="lazy"/><button className="absolute top-0 right-0 rounded-full bg-background" type="button" aria-label={`移除参考图 ${i+1}`} onClick={()=>setRefs(refs.filter((_,j)=>j!==i))}><X size={14}/></button></div>)}</div>}{error && <FieldError>{error}</FieldError>}</Field>
      <Field><FieldLabel htmlFor="asset-name">{noun}名称{style?'':'（选填）'}</FieldLabel><Input autoComplete="off" id="asset-name" required={style} value={name} onChange={e=>setName(e.target.value)}/></Field>
      {action && <TagField value={tags} change={setTags} known={knownTags}/>}
      {!action && <Field><FieldLabel htmlFor="asset-prompt">{noun}提示词</FieldLabel><Textarea id="asset-prompt" value={promptDraft??''} onChange={e=>setPromptDraft(e.target.value)} placeholder={style?'画风说明，或含 {{画风图1}} 等编号图片的完整模板':'可选，描述角色外形特征'}/></Field>}
      {action && <Field>
        <div className="flex items-center justify-between"><FieldLabel htmlFor="action-prompt">动作提示词（{override?'自定义':'跟随默认'}）</FieldLabel>
          {promptDraft!==undefined && <Button type="button" variant="ghost" size="xs" onClick={()=>setPromptDraft(undefined)}>使用默认提示词</Button>}</div>
        <Textarea id="action-prompt" value={promptDraft ?? inherited} onChange={e=>setPromptDraft(e.target.value===inherited ? undefined : e.target.value)} placeholder="留空使用默认提示词"/>
      </Field>}
    </FieldGroup><DialogFooter>
      {removal && <Button type="button" variant="ghost" className="text-destructive sm:mr-auto" disabled={saving||reading} onClick={()=>{setError('');setConfirming(true)}}><Trash2/>删除{noun}</Button>}
      <Button type="button" variant="outline" disabled={saving} onClick={close}>取消</Button><Button type="submit" disabled={!valid || reading || saving}>{saving?'保存中…':asset ? '保存修改' : `添加${noun}`}</Button></DialogFooter>
  </form>
}
