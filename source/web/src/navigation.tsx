import { useEffect, useLayoutEffect, useState } from 'react'
import { Grid2X2, ListOrdered, LogOut, Menu, Monitor, Moon, SlidersHorizontal, Sun } from 'lucide-react'
import { Popover } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import type { Job, Matrix } from './use-matrix'

type Theme='system'|'light'|'dark'
const themeNames={system:'跟随系统',light:'浅色',dark:'深色'}
export function Navigation({mobile,queue,active,onTable,onQueue,onPrompt}:{mobile:boolean;queue:boolean;active:number;onTable:()=>void;onQueue:()=>void;onPrompt:()=>void}) {
  const [theme,setTheme]=useState<Theme>(()=>{const value=localStorage.getItem('draw.theme');return value==='light'||value==='dark'?value:'system'})
  const [logoutError,setLogoutError]=useState('')
  async function logout(){
    try{
      const r=await fetch('/api/logout',{method:'POST'})
      if(!r.ok && r.status!==401)throw Error(`退出失败：HTTP ${r.status}`)
      location.replace('/login')
    }catch(e){setLogoutError(e instanceof Error?e.message:'退出失败')}
  }
  useLayoutEffect(()=>{
    const media=matchMedia('(prefers-color-scheme: dark)')
    const apply=()=>{const dark=theme==='dark'||(theme==='system'&&media.matches); document.documentElement.classList.toggle('dark',dark);document.documentElement.style.colorScheme=dark?'dark':'light'}
    apply(); media.addEventListener('change',apply);return()=>media.removeEventListener('change',apply)
  },[theme])
  const Icon=theme==='system'?Monitor:theme==='dark'?Moon:Sun
  const NavButton=mobile ? Popover.Close : 'button'
  const links=<nav className="sidebar" aria-label="工作台导航">
    <NavButton type="button" aria-current={!queue?'page':undefined} onClick={onTable}><Grid2X2/><span>表格</span></NavButton>
    <NavButton type="button" onClick={onPrompt}><SlidersHorizontal/><span>提示词</span></NavButton>
    <div className="nav-bottom"><NavButton type="button" aria-current={queue?'page':undefined} onClick={onQueue}><ListOrdered/>{active>0 && <b className="queue-count">{active}</b>}<span>生成队列</span></NavButton>
    <label className="theme-choice" title={'外观：'+themeNames[theme]}><Icon/><span>{themeNames[theme]}</span><select aria-label="深色模式" value={theme} onChange={e=>{const v=e.target.value as Theme;localStorage.setItem('draw.theme',v);setTheme(v)}}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
    <button type="button" onClick={logout}><LogOut/><span>退出</span></button></div>{logoutError && <p role="alert" className="job-error">{logoutError}</p>}
  </nav>
  if(!mobile)return links
  return <Popover.Root>
    <Popover.Trigger asChild><Button className="nav-toggle" size="icon" variant="ghost" aria-label="导航菜单"><Menu/></Button></Popover.Trigger>
    <Popover.Portal><Popover.Content className="nav-popover" aria-label="导航菜单" side="bottom" align="start" sideOffset={4} collisionPadding={6}>{links}</Popover.Content></Popover.Portal>
  </Popover.Root>
}

export function PromptEditor({value,preset,save,close}:{value:string;preset:string;save:(s:string)=>Promise<void>;close:()=>void}) {
  const [draft,setDraft]=useState(value),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  return <form className="flex flex-col gap-4" onSubmit={async e=>{e.preventDefault();if(!draft.trim()||busy)return;setBusy(true);try{await save(draft);close()}catch(e){setError(e instanceof Error?e.message:'保存失败')}finally{setBusy(false)}}}>
    <DialogHeader><DialogTitle>生成提示词</DialogTitle><DialogDescription>未自定义提示词的动作使用这里的内容；不影响已提交的任务。</DialogDescription></DialogHeader>
    <Field><FieldLabel htmlFor="sheet-instruction">共用提示词</FieldLabel><Textarea id="sheet-instruction" rows={5} value={draft} onChange={e=>setDraft(e.target.value)}/></Field>
    {error && <p role="alert" className="job-error">{error}</p>}<DialogFooter><Button type="button" variant="outline" onClick={()=>setDraft(preset)}>恢复预设</Button><Button type="submit" disabled={busy||!draft.trim()}>保存</Button></DialogFooter>
  </form>
}

const statuses={running:'生成中',queued:'等待中',done:'已完成',failed:'失败'}
type Context = { exact:boolean; model?:string; toolModel?:string; content:({type:'input_text';text:string}|{type:'input_image';image_url:string})[] }
function JobContext({job,pair,close}:{job:Job;pair:string;close:()=>void}) {
  const [context,setContext]=useState<Context|null>(null),[error,setError]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){
      try{
        const response=await fetch(`/api/jobs/${job.id}/context`,{signal:controller.signal,cache:'no-store'})
        const data=await response.json()
        if(!response.ok)throw Error(data.error || `HTTP ${response.status}`)
        setError('');setContext(data)
      }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'任务上下文读取失败')}
    }
    void load();return()=>controller.abort()
  },[job.id,job.status])
  return <Dialog open onOpenChange={open=>{if(!open)close()}}><DialogContent className="job-context">
    <DialogHeader><DialogTitle>任务 #{job.id} · 上下文</DialogTitle><DialogDescription>{pair} · {statuses[job.status]}{context && (context.exact ? ' · 按请求顺序显示文字和图片' : ' · 旧任务仅保存了部分输入，无法还原完整请求和模型。')}</DialogDescription></DialogHeader>
    {job.error && <p className="job-error">{job.error}</p>}
    {error ? <p role="alert" className="job-error">{error}</p> : !context ? <p role="status">正在读取…</p> : <>
      {context.model && <p className="queue-summary">请求模型：{context.model}<br/>生图模型：{context.toolModel}</p>}
      <div className="context-input">{context.content.map((part,i)=>part.type==='input_text'?<p key={i}>{part.text}</p>:<a key={i} href={part.image_url} target="_blank" rel="noreferrer"><img src={part.image_url} alt={`请求输入 ${i+1}：参考原图`}/></a>)}</div>
    </>}
  </DialogContent></Dialog>
}
export function QueuePage({state,labels}:{state:Matrix;labels:ReadonlyMap<string,string>}) {
  const [selected,setSelected]=useState<Job|null>(null)
  const selectedJob=selected && (state.jobs.find(j=>j.id===selected.id) ?? state.recent.find(j=>j.id===selected.id) ?? selected)
  const running=state.jobs.filter(j=>j.status==='running'),waiting=state.jobs.filter(j=>j.status==='queued')
  const entries=(jobs:Job[])=>jobs.map(j=><li key={j.id}><small>#{j.id}</small>
    <div><div className="job-pair"><strong>{labels.get(j.roleId)}</strong> / <span>{labels.get(j.actionId)}</span></div>{j.error && <p className="job-error">{j.error}</p>}</div>
    <div className="job-entry"><span className="job-tag" data-status={j.status}>{statuses[j.status]}</span><Button variant="outline" size="sm" aria-label={`查看任务 #${j.id} 的上下文`} onClick={()=>setSelected(j)}>上下文</Button></div>
  </li>)
  return <main className="queue-page"><h1>生成队列</h1><p className="queue-summary">生成中 {running.length} / {state.concurrency}　·　等待 {waiting.length}</p>
    <h2>当前任务</h2>{running.length+waiting.length ? <ol>{entries(running)}{entries(waiting)}</ol> : <p className="queue-empty">暂无排队或生成中的任务</p>}
    <h2>最近结束</h2>{state.recent.length ? <ol>{entries(state.recent)}</ol> : <p className="queue-empty">暂无记录</p>}
    {selectedJob && <JobContext key={selectedJob.id} job={selectedJob} pair={`${labels.get(selectedJob.roleId)} / ${labels.get(selectedJob.actionId)}`} close={()=>setSelected(null)}/>}
  </main>
}
