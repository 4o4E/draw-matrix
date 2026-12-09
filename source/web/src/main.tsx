import { useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {Toaster} from 'sonner'
import {VirtualRows} from './virtual-rows'
import {thumb} from './thumb'
import { createRoot } from 'react-dom/client'
import { Archive, ChevronDown, ChevronLeft, ChevronRight, Image as ImageIcon, ImagePlus, ListChecks, Pencil, Plus, RotateCcw, Settings2, Text, Trash2, Upload } from 'lucide-react'
import { Select } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { ResultCopy } from './result-copy'
import { ResultDownload } from './result-download'
import { Login } from './login'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { AssetForm } from './asset-form'
import { ExportRole, ImportActions } from './library-tools'
import { axisName, pairKey, batchPairs, type Axis, type AssetKind, type Asset, type Pair, type Picture } from './matrix'
import { useMatrix, type Job } from './use-matrix'
import {PictureViewer} from './picture-viewer'
import {ImageGallery} from './image-gallery'
import { Navigation, PromptEditor, QueuePage, JobContext, type Page } from './navigation'
import { GenerationSettings, type GenerationInput, type RetrySeed } from './generation-settings'
import './studio.css'

type Plan = { kind:'plan'; title:string; pairs:Pair[]; missingOnly:boolean; seed?:RetrySeed }
type Overlay = { kind:'asset'; axis:AssetKind; asset?:Asset } | Plan | {kind:'job';job:Job} | { kind:'prompt'|'import' } | {kind:'export';role:Asset} | { kind:'pictures'; pictures:Picture[]; cell:string; deleteOnly:boolean } | { kind:'references'; slides:{src:string;alt:string}[]; index:number }

const narrowScreen=window.matchMedia('(max-width:700px), (pointer:coarse) and (max-height:520px) and (max-width:1000px)')
function subscribeScreen(change:()=>void) {
  narrowScreen.addEventListener('change',change)
  return ()=>narrowScreen.removeEventListener('change',change)
}
const isNarrow=()=>narrowScreen.matches

function Studio() {
  const {state,request,error:loadError,reload}=useMatrix()
  const [error,setError]=useState(''),[planError,setPlanError]=useState('')
  const locks=useRef(new Set<string>()),[submitting,setSubmitting]=useState<ReadonlySet<string>>(()=>new Set())
  const viewport=useRef<HTMLDivElement>(null)
  const [page,setPage]=useState<Page>('table')
  const paged=useSyncExternalStore(subscribeScreen,isNarrow)
  const [selectedRole,setSelectedRole]=useState('')
  const [group,setGroup]=useState('')
  const knownTags=useMemo(()=>[...new Set(state?.actions.flatMap(a=>a.tags??[]))].sort((a,b)=>a.localeCompare(b)),[state?.actions])
  const [batchHover,setBatchHover]=useState<{axis:Axis;id:string;missingOnly:boolean}|null>(null)
  const results=useMemo(()=>{
    const map=new Map<string,Picture[]>()
    for(const p of state?.pictures ?? []) {
      const k=`${p.roleId}:${p.actionId}`, group=map.get(k)
      if(group)group.push(p);else map.set(k,[p])
    }
    return map
  },[state])
  const jobs=useMemo(()=>new Map(state?.jobs.map(j=>[`${j.roleId}:${j.actionId}`,j])),[state])
  const labels=useMemo(()=>{
    const names=new Map<string,string>()
    state?.roles.forEach((asset,i)=>names.set(asset.id,asset.name || `角色 ${i+1}`))
    state?.actions.forEach((asset,i)=>names.set(asset.id,asset.name || `动作 ${i+1}`))
    return names
  },[state])
  const [overlay,setOverlay] = useState<Overlay | null>(null)
  const close = () => setOverlay(null)
  async function submit(pairs:({roleId:string;actionId:string}|GenerationInput)[],missingOnly:boolean,plan?:Plan) {
    const inputs=pairs.filter(p=>!locks.current.has(`${p.roleId}:${p.actionId}`))
    if(!inputs.length)return
    const keys=inputs.map(p=>`${p.roleId}:${p.actionId}`)
    keys.forEach(k=>locks.current.add(k));setSubmitting(new Set(locks.current))
    const report=plan?setPlanError:setError;report('')
    try {
      await request('/api/jobs','POST',{pairs:inputs,missingOnly})
      if(plan)setOverlay(current=>current===plan?null:current)
    }catch(e){report(e instanceof Error?e.message:'提交失败')}
    finally{keys.forEach(k=>locks.current.delete(k));setSubmitting(new Set(locks.current))}
  }
  function openPlan(plan:Plan){setPlanError('');setOverlay(plan)}
  async function save(axis:AssetKind, asset:Asset) {
    await request(`/api/assets/${axis}/${asset.id}`,'PUT',asset)
    if(paged && axis==='role')setSelectedRole(asset.id)
    close()
  }
  if(!state)return <main className="network-state">{loadError || '正在读取图库…'}{loadError && <Button onClick={reload}>重新读取</Button>}</main>
  const {roles}=state
  const selectedTag=group.startsWith('t:')?group.slice(2):''
  const actions=!group ? state.actions : group==='untagged' ? state.actions.filter(a=>!a.tags?.length) : state.actions.filter(a=>a.tags?.includes(selectedTag))
  const roleIndex=paged ? Math.max(0,roles.findIndex(role=>role.id===selectedRole)) : 0
  const columns=paged ? roles.slice(roleIndex,roleIndex+1) : roles
  const planBusy=overlay?.kind==='plan' && overlay.pairs.some(pair=>submitting.has(pairKey(pair)))
  const selectedJob=overlay?.kind==='job' && (state.jobs.find(j=>j.id===overlay.job.id)??state.recent.find(j=>j.id===overlay.job.id)??overlay.job)
  function removalFor(axis:AssetKind,asset:Asset){
    if(axis==='style')return {label:asset.name!,pictureCount:0,active:false,submit:async()=>{await request(`/api/assets/style/${asset.id}`,'DELETE');close()}}
    const column=axis==='role'?'roleId':'actionId',pictureCount=state!.pictures.reduce((count,p)=>count+Number(p[column]===asset.id),0)
    return {label:labels.get(asset.id)??asset.name??axisName[axis],pictureCount,active:state!.jobs.some(j=>j[column]===asset.id && (j.status==='running'||j.status==='queued')),submit:async()=>{
      try{await request(`/api/assets/${axis}/${asset.id}`,'DELETE',{pictureCount})}
      catch(e){await reload();throw e}
      setOverlay(current=>current===overlay?null:current)
    }}
  }
  function axisHeader(axis:Axis, asset:Asset) {
    const isRole=axis==='role', other=isRole ? actions : roles
    const label=labels.get(asset.id)!
    const imageKind=isRole?'形象图':'参考图'
    const preview=(index:number)=>setOverlay({kind:'references',index,slides:asset.refs.map((src,i)=>({src,alt:`${label} · ${imageKind} ${i+1}`}))})
    const heading=<>
      {isRole ? <div className="role-refs" role="group" aria-label={`${label}的形象图`}>{asset.refs.map((src,i)=>
        <button key={i} aria-label={`预览${label}形象图 ${i+1}`} onClick={()=>preview(i)}><img src={thumb(src)} alt="" loading="lazy" decoding="async"/></button>
      )}</div> : asset.refs.length ? <button className="action-ref" aria-label={`预览${label}参考图，共 ${asset.refs.length} 张`} onClick={()=>preview(0)}>
        <img src={thumb(asset.refs[0])} alt="" loading="lazy" decoding="async"/>
      </button> : <span className="action-ref" role="img" aria-label="仅提示词，无参考图"><Text/></span>}
      <div className="asset-tools"><button className="asset-caption" aria-label={`编辑${axisName[axis]}：${label}`} title={asset.prompt || `编辑${axisName[axis]}`} onClick={()=>setOverlay({kind:'asset',axis,asset})}><span>{label}</span><Pencil aria-hidden="true"/></button>
        {isRole && <Button size="icon-xs" variant="ghost" aria-label={`导出${label}成图`} title="导出角色成图 ZIP" onClick={()=>setOverlay({kind:'export',role:asset})}><Archive/></Button>}
      </div>
    </>
    if(paged && !isRole)return <div className="axis">{heading}</div>
    const available=other.filter(o=>{const key=isRole?`${asset.id}:${o.id}`:`${o.id}:${asset.id}`,job=jobs.get(key);return !submitting.has(key)&&(!job || job.status==='failed')})
    const missing=batchPairs(axis,asset,available,results)
    const hover=(missingOnly:boolean)=>({onMouseEnter:()=>setBatchHover({axis,id:asset.id,missingOnly}),onMouseLeave:()=>setBatchHover(null)})
    return <div className="axis">{heading}
      <div className="axis-actions"><Button {...hover(true)} variant="outline" size="sm" disabled={!missing.length} aria-label={`${label}：补齐 ${missing.length} 张`} onClick={()=>{setBatchHover(null);openPlan({kind:'plan',title:`${label} · 补齐缺图`,pairs:missing,missingOnly:true})}}><ListChecks data-icon="inline-start"/>补齐 {missing.length}</Button>
        <Button {...hover(false)} variant="outline" size="sm" disabled={!available.length} aria-label={`${label}：全部生成 ${available.length} 张`} title="每格追加一张" onClick={()=>{setBatchHover(null);openPlan({kind:'plan',title:`${label} · 全部生成`,pairs:batchPairs(axis,asset,available),missingOnly:false})}}><RotateCcw data-icon="inline-start"/>全部 {available.length}</Button></div>
    </div>
  }
  function add(axis:AssetKind) { return <button className="add-control" title={`添加${axisName[axis]}`} aria-label={`添加${axisName[axis]}`} onClick={()=>setOverlay({kind:'asset',axis})}><Plus/><span>添加{axisName[axis]}</span></button> }
  return <div className="studio"><div className="studio-tools"><Navigation mobile={paged} page={page} active={state.jobs.filter(j=>j.status==='running'||j.status==='queued').length} navigate={p=>{setPage(p);if(p==='queue')void reload()}} onPrompt={()=>setOverlay({kind:'prompt'})}/>
    {paged && page==='table' && <nav className="role-switcher" aria-label="角色列切换">
      <Button size="icon" variant="ghost" aria-label="上一个角色" disabled={roleIndex===0} onClick={()=>setSelectedRole(roles[roleIndex-1].id)}><ChevronLeft/></Button>
      <Select.Root disabled={!roles.length} value={columns[0]?.id ?? ''} onValueChange={setSelectedRole}>
        <Select.Trigger className="role-picker" aria-label="选择角色列"><Select.Value placeholder="暂无角色"/><Select.Icon asChild><ChevronDown size={16}/></Select.Icon></Select.Trigger>
        <Select.Portal><Select.Content className="role-menu" position="popper" sideOffset={4} collisionPadding={6}><Select.Viewport>
          {roles.map(role=><Select.Item key={role.id} className="role-option" value={role.id} textValue={labels.get(role.id)}>
            <Select.ItemText><span className="role-choice"><img src={thumb(role.refs[0])} alt="" loading="lazy"/><span>{labels.get(role.id)}</span></span></Select.ItemText>
          </Select.Item>)}
        </Select.Viewport></Select.Content></Select.Portal>
      </Select.Root>
      <Button size="icon" variant="ghost" aria-label="下一个角色" disabled={roleIndex+1>=roles.length} onClick={()=>setSelectedRole(roles[roleIndex+1].id)}><ChevronRight/></Button>
      {add('role')}
    </nav>}
    </div><div className="workspace">
    {(loadError || (error && overlay?.kind!=='plan')) && <div className="network-state" role="alert">{loadError || error}<Button variant="ghost" size="sm" onClick={()=>{setError('');void reload()}}>关闭并刷新</Button></div>}
    <main className="sheet" hidden={page!=='table'} aria-label="生成表格"><div ref={viewport} className="viewport" tabIndex={0} aria-label={paged?'纵向滚动动作':'横向或纵向滚动矩阵'}>
    <table aria-label="角色与动作交叉矩阵" aria-rowcount={actions.length+1} style={{'--columns':columns.length} as CSSProperties}>
      <colgroup><col className="axis-col"/>{columns.map(role=><col key={role.id} className="cell-col"/>)}</colgroup>
      <thead><tr><th className="origin"><div className="corner"><span>角色形象</span><span>动作参考</span></div></th>{columns.map(role=><th key={role.id} scope="col">{axisHeader('role',role)}</th>)}</tr></thead>
      <VirtualRows actions={actions} columns={columns.length}>{action=><><th scope="row">{axisHeader('action',action)}</th>{columns.map(role=>{
        const pair={role,action}, key=pairKey(pair), pictures=results.get(key)
        const cell=`${labels.get(role.id)} · ${labels.get(action.id)}`
        const latest=pictures?.at(-1), count=pictures?.length ?? 0
        const label=`${cell} · 图 ${count}`
        const job=jobs.get(key), pending=job?.status==='queued'||job?.status==='running', locked=pending||submitting.has(key)
        const generate=()=>{if(state.videoModesEnabled&&action.refs.some(src=>src.endsWith('.gif'))){openPlan({kind:'plan',title:'生成设置',pairs:[pair],missingOnly:!latest})}else void submit([{roleId:role.id,actionId:action.id}],!latest)}
        const highlighted=batchHover && !locked && (batchHover.axis==='role'?role.id:action.id)===batchHover.id && (!batchHover.missingOnly || !latest)
        return <td className="tilebox" data-highlighted={highlighted || undefined} key={key}>
          {latest ? <button className="thumbnail" aria-label={`查看：${label}，共 ${count} 张`} onClick={()=>setOverlay({kind:'pictures',pictures:pictures!,cell,deleteOnly:false})}>
            <img src={thumb(latest.src)} alt={label} draggable={false} loading="lazy" decoding="async"/>
          </button> : <button className="thumbnail placeholder" disabled={locked} aria-label={`生成首张：${cell}`} onClick={generate}><ImageIcon aria-hidden="true"/></button>}
          {count>1 && <span className="picture-count" aria-label={`共 ${count} 张`}>{count}</span>}
          {pending && <span className="cell-status" role="status" data-status={job.status}>{job.status==='running'?'生成中':'排队中'}</span>}
          {job?.status==='failed' && <button className="cell-error" title={job.error??'查看失败原因'} onClick={()=>setOverlay({kind:'job',job})}>生成失败 · 详情 / 重试</button>}
          <div className="cell-tools">
            <Button variant="ghost" size={latest?'icon-sm':'sm'} disabled={locked} title={latest?'再生成一张':'生成首张'} aria-label={`生成：${cell}`} onClick={generate}>{latest?<RotateCcw/>:<><ImagePlus data-icon="inline-start"/>点击生成</>}</Button>
            <Button variant="ghost" size="icon-sm" disabled={locked} title="生成设置" aria-label={`生成设置：${cell}`} onClick={()=>openPlan({kind:'plan',title:'生成设置',pairs:[pair],missingOnly:!latest})}><Settings2/></Button>
            {latest && <><ResultCopy key={latest.id} src={latest.src} label={label}/><ResultDownload src={latest.src} label={label}/><Button size="icon-sm" variant="ghost" title="删除图片" aria-label={`删除：${label}`} onClick={()=>setOverlay({kind:'pictures',pictures:pictures!,cell,deleteOnly:true})}><Trash2/></Button></>}
          </div></td>
      })}</>}</VirtualRows></table></div>
      {!paged && <aside className="add-column">{add('role')}</aside>}<footer className="add-row">
        <select aria-label="参考图分组" value={group} onChange={e=>{viewport.current!.scrollTop=0;setGroup(e.target.value);setBatchHover(null)}}><option value="">全部</option><option value="untagged">未打标签</option>
          {selectedTag && !knownTags.includes(selectedTag) && <option value={group}>{selectedTag}</option>}{knownTags.map(tag=><option key={tag} value={'t:'+tag}>{tag}</option>)}
        </select>{add('action')}<button className="add-control" onClick={()=>setOverlay({kind:'import'})}><Upload/><span>批量导入</span></button>
      </footer>{!paged && <div className="rail-end" aria-hidden="true"/>}</main>
    {page==='styles' && <main className="styles-page"><header><h1>画风预设</h1>{add('style')}</header>
      {!state.styles.length && <p className="queue-empty">还没有画风预设</p>}<div className="style-library">{state.styles.map(s=><article key={s.id}>
        <div className="style-images">{s.refs.map((src,i)=><button key={i} aria-label={`预览${s.name}画风图${i+1}`} onClick={()=>setOverlay({kind:'references',slides:s.refs.map((src,j)=>({src,alt:`${s.name} · 画风图${j+1}`})),index:i})}><img src={thumb(src)} alt="" loading="lazy" decoding="async"/></button>)}</div>
        <Button variant="ghost" aria-label={`编辑画风：${s.name}`} onClick={()=>setOverlay({kind:'asset',axis:'style',asset:s})}>{s.name}<Pencil/></Button>{s.prompt && <p>{s.prompt}</p>}
      </article>)}</div></main>}
    {page==='queue' && <QueuePage state={state} labels={labels} select={job=>setOverlay({kind:'job',job})}/>}</div>
    {overlay?.kind==='pictures' ? <PictureViewer pictures={overlay.pictures} cell={overlay.cell} deleteOnly={overlay.deleteOnly} remove={id=>request(`/api/pictures/${id}`,'DELETE')} close={close}/>
      : overlay?.kind==='references' ? <ImageGallery slides={overlay.slides} index={overlay.index} close={close}/>
      : overlay?.kind==='import' ? <ImportActions known={knownTags} initialTag={selectedTag} reload={reload} close={close}/>
      : overlay?.kind==='export' ? <ExportRole role={overlay.role} label={labels.get(overlay.role.id)!} actions={actions} results={results} group={group} close={close}/>
      : selectedJob ? <JobContext key={selectedJob.id} job={selectedJob} pair={`${labels.get(selectedJob.roleId)} · ${labels.get(selectedJob.actionId)}`} close={close}
        canRetry={jobs.get(`${selectedJob.roleId}:${selectedJob.actionId}`)?.id===selectedJob.id}
        retry={async()=>{try{await request(`/api/jobs/${selectedJob.id}/retry`,'POST')}catch(e){await reload();throw e}}}
        adjust={ctx=>{const role=roles.find(r=>r.id===selectedJob.roleId),action=state.actions.find(a=>a.id===selectedJob.actionId);if(!role||!action){close();return}
          openPlan({kind:'plan',title:`调整任务 #${selectedJob.id}`,pairs:[{role,action}],missingOnly:false,seed:{id:selectedJob.id,template:ctx.template,styleId:ctx.style?.id,videoMode:ctx.videoMode}})}}/>
      : overlay && <Dialog open onOpenChange={open=>{if(!open && !planBusy)close()}}><DialogContent className={overlay.kind==='plan'?'generation-settings':'max-h-[90dvh] overflow-auto'}>
      {overlay.kind==='asset' && <AssetForm axis={overlay.axis} asset={overlay.asset} knownTags={knownTags} initialTag={selectedTag} instruction={state.instruction} save={asset=>save(overlay.axis,asset)} removal={overlay.asset && removalFor(overlay.axis,overlay.asset)} close={close}/>}
      {overlay.kind==='prompt' && <PromptEditor value={state.instruction} preset={state.defaultPrompt} save={instruction=>request('/api/prompt','PUT',{instruction})} close={close}/>}
      {overlay.kind==='plan' && <GenerationSettings pairs={overlay.pairs} title={overlay.title} styles={state.styles} instruction={state.instruction} videoModesEnabled={state.videoModesEnabled} labels={labels} busy={planBusy} error={planError} seed={overlay.seed} submit={inputs=>void submit(overlay.seed?inputs.map(p=>({...p,retryOf:overlay.seed!.id})):inputs,overlay.missingOnly,overlay)} close={close}/>}
    </DialogContent></Dialog>}</div>
}

createRoot(document.getElementById('root')!).render(location.pathname==='/login'?<Login/>:<><Studio/><Toaster position="bottom-center" offset={72}/></>)
