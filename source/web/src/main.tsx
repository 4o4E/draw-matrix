import { useMemo, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { Image as ImageIcon, ImagePlus, ListChecks, Plus, RotateCcw, Text, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ResultCopy } from './result-copy'
import { ResultDownload } from './result-download'
import { Login } from './login'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AssetForm } from './asset-form'
import { axisName, pairKey, batchPairs, type Axis, type Asset, type Pair, type Picture } from './matrix'
import { useMatrix } from './use-matrix'
import { PictureViewer } from './picture-viewer'
import { Navigation, PromptEditor, QueuePage } from './navigation'
import './studio.css'

type Plan = { kind:'plan'; title:string; pairs:Pair[]; missingOnly:boolean }
type Overlay = { kind:'asset'; axis:Axis; asset?:Asset } | Plan | { kind:'prompt' } | { kind:'pictures'; pictures:Picture[]; cell:string; deleteOnly:boolean }

function Studio() {
  const {state,request,error:loadError,reload}=useMatrix()
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const [queue,setQueue]=useState(false)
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
  async function submit(pairs:Pair[],missingOnly:boolean) {
    setBusy(true);setError('')
    try {
      await request('/api/jobs','POST',{pairs:pairs.map(({role,action})=>({roleId:role.id,actionId:action.id})),missingOnly})
      close()
    } catch(e){setError(e instanceof Error?e.message:'提交失败')}
    finally {setBusy(false)}
  }
  async function save(axis:Axis, asset:Asset) {
    await request(`/api/assets/${axis}/${asset.id}`,'PUT',asset); close()
  }
  if(!state)return <main className="network-state">{loadError || '正在读取图库…'}{loadError && <Button onClick={reload}>重新读取</Button>}</main>
  const {roles,actions}=state
  function axisHeader(axis:Axis, asset:Asset) {
    const isRole=axis==='role', other=isRole ? actions : roles
    const available=other.filter(o=>{const job=jobs.get(isRole?`${asset.id}:${o.id}`:`${o.id}:${asset.id}`);return !job || job.status==='failed'})
    const missing=batchPairs(axis,asset,available,results)
    const label=labels.get(asset.id)
    const hover=(missingOnly:boolean)=>({onMouseEnter:()=>setBatchHover({axis,id:asset.id,missingOnly}),onMouseLeave:()=>setBatchHover(null)})
    return <div className="axis">
      <button className="item-head" title={asset.prompt || `编辑${axisName[axis]}`} aria-label={`编辑${axisName[axis]}：${label}`} onClick={()=>setOverlay({kind:'asset',axis,asset})}>
        <span className="ref-icon">{asset.refs.length ? <img alt="" src={asset.refs[0]}/> : <Text/>}</span><span className="asset-caption">{label}</span>
      </button><div className="axis-actions"><Button {...hover(true)} variant="outline" size="sm" disabled={busy || !missing.length} aria-label={`${label}：补齐 ${missing.length} 张`} onClick={()=>{setBatchHover(null);setError('');setOverlay({kind:'plan',title:`${label} · 补齐缺图`,pairs:missing,missingOnly:true})}}><ListChecks data-icon="inline-start"/>补齐 {missing.length}</Button>
        <Button {...hover(false)} variant="outline" size="sm" disabled={busy || !available.length} aria-label={`${label}：全部生成 ${available.length} 张`} title="每格追加一张" onClick={()=>{setBatchHover(null);setError('');setOverlay({kind:'plan',title:`${label} · 全部生成`,pairs:batchPairs(axis,asset,available),missingOnly:false})}}><RotateCcw data-icon="inline-start"/>全部 {available.length}</Button></div>
    </div>
  }
  function add(axis:Axis) { return <button className="add-control" title={`添加${axisName[axis]}`} aria-label={`添加${axisName[axis]}`} onClick={()=>setOverlay({kind:'asset',axis})}><Plus/><span>添加{axisName[axis]}</span></button> }
  return <div className="studio"><Navigation queue={queue} active={state.jobs.filter(j=>j.status==='running'||j.status==='queued').length} onTable={()=>setQueue(false)} onQueue={()=>{setQueue(true);void reload()}} onPrompt={()=>setOverlay({kind:'prompt'})}/>
    <div className="workspace">
    {(loadError || (error && overlay?.kind!=='plan')) && <div className="network-state" role="alert">{loadError || error}<Button variant="ghost" size="sm" onClick={()=>{setError('');void reload()}}>关闭并刷新</Button></div>}
    <main className="sheet" hidden={queue} aria-label="生成表格"><div className="viewport" tabIndex={0} aria-label="横向或纵向滚动矩阵">
    <table aria-label="角色与动作交叉矩阵" style={{'--columns':roles.length} as CSSProperties}>
      <colgroup><col className="axis-col"/>{roles.map(role=><col key={role.id} className="cell-col"/>)}</colgroup>
      <thead><tr><th className="origin"><div className="corner"><span>角色形象</span><span>动作参考</span></div></th>{roles.map(role=><th key={role.id} scope="col">{axisHeader('role',role)}</th>)}</tr></thead>
      <tbody>{actions.map(action=><tr key={action.id}><th scope="row">{axisHeader('action',action)}</th>{roles.map(role=>{
        const pair={role,action}, key=pairKey(pair), pictures=results.get(key)
        const cell=`${labels.get(role.id)} · ${labels.get(action.id)}`
        const latest=pictures?.at(-1), previous=pictures?.at(-2), count=pictures?.length ?? 0
        const label=`${cell} · 图 ${count}`
        const job=jobs.get(key), pending=job?.status==='queued'||job?.status==='running'
        const generate=()=>void submit([pair],!latest)
        const highlighted=batchHover && !busy && !pending && (batchHover.axis==='role'?role.id:action.id)===batchHover.id && (!batchHover.missingOnly || !latest)
        return <td className="tilebox" data-highlighted={highlighted || undefined} key={key}>
          {latest ? <button className="thumbnail" aria-label={`查看：${label}，共 ${count} 张`} onClick={()=>setOverlay({kind:'pictures',pictures:pictures!,cell,deleteOnly:false})}>
            {previous && <img className="previous-photo" src={previous.src} alt="" draggable={false}/>}
            <img src={latest.src} alt={label} draggable={false}/>
          </button> : <button className="thumbnail placeholder" disabled={busy||pending} aria-label={`生成首张：${cell}`} onClick={generate}><ImageIcon aria-hidden="true"/></button>}
          {count>0 && <span className="picture-count" aria-label={`共 ${count} 张`}>{count}</span>}
          {pending && <span className="cell-status" role="status" data-status={job.status}>{job.status==='running'?'生成中':'排队中'}</span>}
          {job?.status==='failed' && <button className="cell-error" title={job.error??'查看失败原因'} onClick={()=>setQueue(true)}>生成失败 · 查看</button>}
          <div className="cell-tools">
            <Button variant="ghost" size={latest?'icon-sm':'sm'} disabled={busy||pending} title={latest?'再生成一张':'生成首张'} aria-label={`生成：${cell}`} onClick={generate}>{latest?<RotateCcw/>:<><ImagePlus data-icon="inline-start"/>点击生成</>}</Button>
            {latest && <><ResultCopy key={latest.id} src={latest.src} label={label}/><ResultDownload src={latest.src} label={label}/><Button size="icon-sm" variant="ghost" title="删除图片" aria-label={`删除：${label}`} onClick={()=>setOverlay({kind:'pictures',pictures:pictures!,cell,deleteOnly:true})}><Trash2/></Button></>}
          </div></td>
      })}</tr>)}</tbody></table></div>
      <aside className="add-column">{add('role')}</aside><footer className="add-row">{add('action')}</footer><div className="rail-end" aria-hidden="true"/></main>
    {queue && <QueuePage state={state} labels={labels}/>}</div>
    {overlay?.kind==='pictures' ? <PictureViewer pictures={overlay.pictures} cell={overlay.cell} deleteOnly={overlay.deleteOnly} remove={id=>request(`/api/pictures/${id}`,'DELETE')} close={close}/>
      : overlay && <Dialog open onOpenChange={open=>{if(!open)close()}}><DialogContent className="max-h-[90dvh] overflow-auto">
      {overlay.kind==='asset' && <AssetForm axis={overlay.axis} asset={overlay.asset} instruction={state.instruction} save={asset=>save(overlay.axis,asset)} close={close}/>}
      {overlay.kind==='prompt' && <PromptEditor value={state.instruction} preset={state.defaultPrompt} save={instruction=>request('/api/prompt','PUT',{instruction})} close={close}/>}
      {overlay.kind==='plan' && <><DialogHeader><DialogTitle>{overlay.title}</DialogTitle><DialogDescription>将提交 {overlay.pairs.length} 张，调用 New API 并按实际生成计费。</DialogDescription></DialogHeader>
        <ol className="plan">{overlay.pairs.map(p=><li key={pairKey(p)}><span>{labels.get(p.role.id)} · {labels.get(p.action.id)}</span><small>{results.has(pairKey(p)) ? '追加一张' : '首次生成'}</small></li>)}</ol>{error && <p role="alert" className="job-error">{error}</p>}<DialogFooter><Button variant="outline" onClick={close}>取消</Button><Button disabled={busy} onClick={()=>void submit(overlay.pairs,overlay.missingOnly)}>确认生成 {overlay.pairs.length} 张</Button></DialogFooter></>}
    </DialogContent></Dialog>}</div>
}

createRoot(document.getElementById('root')!).render(location.pathname==='/login'?<Login/>:<Studio/>)
