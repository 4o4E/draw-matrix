import { useLayoutEffect, useState } from 'react'
import { Grid2X2, ListOrdered, LogOut, Menu, Monitor, Moon, Palette, SlidersHorizontal, Sun } from 'lucide-react'
import { Popover } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import type { Job, Matrix } from './use-matrix'
import { RequestContext, type Context } from './request-context'
import { RetryControl } from './retry-control'

type Theme='system'|'light'|'dark'
const themeNames={system:'跟随系统',light:'浅色',dark:'深色'}
export type Page='table'|'styles'|'queue'
export function Navigation({mobile,page,active,navigate,onPrompt}:{mobile:boolean;page:Page;active:number;navigate:(page:Page)=>void;onPrompt:()=>void}) {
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
    <NavButton type="button" aria-current={page==='table'?'page':undefined} onClick={()=>navigate('table')}><Grid2X2/><span>表格</span></NavButton>
    <NavButton type="button" aria-current={page==='styles'?'page':undefined} onClick={()=>navigate('styles')}><Palette/><span>画风预设</span></NavButton>
    <NavButton type="button" onClick={onPrompt}><SlidersHorizontal/><span>提示词</span></NavButton>
    <div className="nav-bottom"><NavButton type="button" aria-current={page==='queue'?'page':undefined} onClick={()=>navigate('queue')}><ListOrdered/>{active>0 && <b className="queue-count">{active}</b>}<span>生成队列</span></NavButton>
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
    <DialogHeader><DialogTitle>生成提示词</DialogTitle><DialogDescription>静态图动作默认使用这里的内容；含 GIF 的动作使用视频默认词。不影响已提交的任务。</DialogDescription></DialogHeader>
    <Field><FieldLabel htmlFor="sheet-instruction">共用提示词</FieldLabel><Textarea id="sheet-instruction" rows={5} value={draft} onChange={e=>setDraft(e.target.value)}/></Field>
    {error && <p role="alert" className="job-error">{error}</p>}<DialogFooter><Button type="button" variant="outline" onClick={()=>setDraft(preset)}>恢复预设</Button><Button type="submit" disabled={busy||!draft.trim()}>保存</Button></DialogFooter>
  </form>
}

export const statuses={running:'生成中',queued:'排队中',cancelling:'正在取消',cancelled:'已取消',done:'已完成',failed:'失败'}
export function JobContext({job,pair,canRetry,retry,adjust,cancel,close}:{job:Job;pair:string;canRetry:boolean;retry:(maxAttempts:number)=>Promise<void>;adjust:(context:Context)=>void;cancel:()=>Promise<void>;close:()=>void}) {
  const [context,setContext]=useState<Context|null>(null),[sending,setSending]=useState(false),[issue,setIssue]=useState('')
  return <Dialog open onOpenChange={open=>{if(!open && !sending)close()}}><DialogContent className="job-context" showCloseButton={!sending}>
    <DialogHeader><DialogTitle>任务 #{job.id} · 上下文</DialogTitle><DialogDescription>{pair} · {statuses[job.status]}{job.retryTotal?` ${job.retryAttempt}/${job.retryTotal}`:''}</DialogDescription></DialogHeader>
    <div className="job-context-scroll">
    {job.error && <p className="job-error break-words"><strong>失败原因：</strong>{job.error}</p>}
    {(job.status==='running'||job.status==='queued')&&<div className="flex flex-wrap gap-2"><Button variant="outline" disabled={sending} onClick={async()=>{setSending(true);try{await cancel()}catch(e){setIssue((e as Error).message)}finally{setSending(false)}}}>取消此任务</Button><Button disabled={!context||sending} onClick={()=>context&&adjust(context)}>调整提示词再生成</Button></div>}
    {job.status==='failed' && (canRetry?<div className="grid gap-2"><p className="queue-summary">{context?.resumable?'继续获取原视频只查询已有方舟任务，不重新生成。调整后生成会创建新任务。':job.kind==='video'?'重试会创建新任务，可能再次计费。也可使用当前素材调整后生成。':'重试会创建新任务（可选多次重试，出图即停），可能再次计费。也可使用当前素材调整后生成。'}</p>
      <div className="flex flex-wrap gap-2">
        <RetryControl variant="default" multi={job.kind!=='video'&&!context?.resumable} disabled={!context?.exact||sending} label={sending?'正在提交…':context?.resumable?'继续获取原视频':'按原请求重试'} onRetry={async n=>{setSending(true);setIssue('');try{await retry(n);close()}catch(e){setIssue(e instanceof Error?e.message:'重试提交失败')}finally{setSending(false)}}}/>
        <Button variant="outline" disabled={!context||sending} onClick={()=>context && adjust(context)}>调整后生成</Button>
      </div></div>:<p className="queue-summary">此格已有更新的任务。</p>)}
    {issue&&<p className="job-error" role="alert">{issue}</p>}
    <RequestContext jobId={job.id} status={job.status} onLoad={setContext}/>
    </div>
  </DialogContent></Dialog>
}
export function QueuePage({state,labels,select,retry,submitting}:{state:Matrix;labels:ReadonlyMap<string,string>;select:(job:Job)=>void;retry:(job:Job,maxAttempts:number)=>void;submitting:ReadonlySet<string>}) {
  const running=state.jobs.filter(j=>j.status==='running'||j.status==='cancelling'),waiting=state.jobs.filter(j=>j.status==='queued')
  const latestFailed=new Set(state.jobs.filter(j=>j.status==='failed').map(j=>j.id))
  const entries=(jobs:Job[])=>jobs.map(j=>{
    const canQuickRetry=j.status==='failed'&&j.retryable&&latestFailed.has(j.id)
    return <li key={j.id}><small>#{j.id}</small>
      <div><div className="job-pair"><strong>{labels.get(j.roleId)}</strong> / <span>{labels.get(j.actionId)}</span></div>{j.error && <p className="job-error">{j.error}</p>}</div>
      <div className="job-entry">
        <span className="job-tag" data-status={j.status}>{statuses[j.status]}{j.retryTotal?` ${j.retryAttempt}/${j.retryTotal}`:''}</span>
        {canQuickRetry && <RetryControl size="sm" variant="outline" multi={j.kind!=='video'} disabled={submitting.has(`${j.roleId}:${j.actionId}`)} label={j.resumable?'续查视频':'原词重试'} onRetry={n=>retry(j,n)}/>}
        <Button variant="outline" size="sm" aria-label={`查看任务 #${j.id} 的上下文`} onClick={()=>select(j)}>{j.status==='failed'?'详情':'上下文'}</Button>
      </div>
    </li>
  })
  return <main className="queue-page"><h1>生成队列</h1><p className="queue-summary">生成中 {running.length} / {state.concurrency}　·　等待 {waiting.length}</p>
    <h2>当前任务</h2>{running.length+waiting.length ? <ol>{entries(running)}{entries(waiting)}</ol> : <p className="queue-empty">暂无排队或生成中的任务</p>}
    <h2>最近结束</h2>{state.recent.length ? <ol>{entries(state.recent)}</ol> : <p className="queue-empty">暂无记录</p>}
  </main>
}
