import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { Asset, Picture } from './matrix'

export const imageTypes='image/png,image/jpeg,image/webp'
export const actionTypes=imageTypes+',image/gif'
export const parseTags=(value:string)=>[...new Set(value.split(/[,，]/).map(s=>s.trim()).filter(Boolean))]

export function TagField({value,change,known}:{value:string;change:(v:string)=>void;known:string[]}) {
  const selected=parseTags(value),remaining=known.filter(tag=>!selected.includes(tag))
  return <Field><FieldLabel htmlFor="action-tags">标签</FieldLabel><div className="tag-fields">
    <Input id="action-tags" placeholder="多个标签用逗号分隔" value={value} onChange={e=>change(e.target.value)}/>
    {remaining.length>0 && <select aria-label="添加已有标签" value="" onChange={e=>change([...selected,e.target.value].join('，'))}><option value="" disabled>已有标签</option>{remaining.map(t=><option key={t}>{t}</option>)}</select>}
  </div></Field>
}

export function ImportActions({known,initialTag,reload,close}:{known:string[];initialTag:string;reload:()=>Promise<void>;close:()=>void}) {
  const [tags,setTags]=useState(initialTag),[files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false)
  const [errors,setErrors]=useState<string[]>([]),[saved,setSaved]=useState(0)
  const dismiss=()=>{if(!busy)close()}
  async function submit(){
    setBusy(true);setErrors([]);setSaved(0)
    const failures:string[]=[],query=new URLSearchParams(parseTags(tags).map(tag=>['tag',tag]))
    let count=0
    try{
      for(const file of files){
        try{
          const response=await fetch(`/api/import/actions/${crypto.randomUUID()}?${query}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:file})
          if(response.status===401){location.replace('/login');return}
          if(!response.ok){const data=await response.json();throw Error(data.error || `HTTP ${response.status}`)}
          setSaved(++count)
        }catch(e){failures.push(`${file.name}：${e instanceof Error?e.message:'导入失败'}`)}
      }
      if(count)await reload()
      if(!failures.length){close();return}
      setErrors(failures);setFiles([])
    }finally{setBusy(false)}
  }
  return <Dialog open onOpenChange={open=>{if(!open)dismiss()}}><DialogContent showCloseButton={!busy}>
    <DialogHeader><DialogTitle>批量导入参考图</DialogTitle><DialogDescription>每个文件新增一行动作，可选 PNG、JPEG、静态 WebP 或 GIF。</DialogDescription></DialogHeader>
    <fieldset disabled={busy} className="grid min-w-0 gap-4"><Field><FieldLabel htmlFor="import-files">选择图片</FieldLabel><Input id="import-files" type="file" multiple accept={actionTypes} onChange={e=>{setFiles(Array.from(e.target.files??[]));setErrors([]);setSaved(0);e.target.value=''}}/></Field>
    <TagField value={tags} change={setTags} known={known}/></fieldset>
    {busy && <p role="status">已导入 {saved} / {files.length}</p>}
    {errors.length>0 && <div role="alert" className="import-errors"><p>已导入 {saved} 张，{errors.length} 张失败</p><ul>{errors.map((message,i)=><li key={i}>{message}</li>)}</ul></div>}
    <DialogFooter><Button variant="outline" disabled={busy} onClick={dismiss}>关闭</Button><Button disabled={busy||!files.length} onClick={()=>void submit()}>导入 {files.length} 张</Button></DialogFooter>
  </DialogContent></Dialog>
}

export function ExportRole({role,label,actions,results,group,close}:{role:Asset;label:string;actions:Asset[];results:ReadonlyMap<string,Picture[]>;group:string;close:()=>void}) {
  const [history,setHistory]=useState(false),query=new URLSearchParams()
  if(group==='untagged')query.set('untagged','1');else if(group)query.set('tag',group.slice(2))
  if(history)query.set('history','1')
  const count=actions.reduce((n,a)=>{const pics=results.get(`${role.id}:${a.id}`);return n+(pics?(history?pics.length:1):0)},0)
  return <Dialog open onOpenChange={open=>{if(!open)close()}}><DialogContent>
    <DialogHeader><DialogTitle>导出角色成图</DialogTitle><DialogDescription>{label} · {group==='untagged'?'未打标签':group?group.slice(2):'全部'} · {count} 张</DialogDescription></DialogHeader>
    <label className="flex items-center gap-2"><input type="checkbox" checked={history} onChange={e=>setHistory(e.target.checked)}/>包含历史版本</label>
    <DialogFooter><Button variant="outline" onClick={close}>取消</Button>{count ? <Button asChild><a href={`/api/roles/${role.id}/export.zip?${query}`} download>下载 ZIP</a></Button> : <Button disabled>暂无成图</Button>}</DialogFooter>
  </DialogContent></Dialog>
}
