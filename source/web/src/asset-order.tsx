import {useState} from 'react'
import {DndContext,closestCenter,KeyboardSensor,PointerSensor,useSensor,useSensors} from '@dnd-kit/core'
import {SortableContext,arrayMove,sortableKeyboardCoordinates,useSortable,verticalListSortingStrategy} from '@dnd-kit/sortable'
import {CSS} from '@dnd-kit/utilities'
import {GripVertical} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog'
import {axisName,type Asset,type Axis} from './matrix'
import {thumb} from './thumb'

function OrderRow({asset,label,selected,select,disabled}:{asset:Asset;label:string;selected:boolean;select:()=>void;disabled:boolean}){
  const {attributes,listeners,setActivatorNodeRef,setNodeRef,transform,transition,isDragging}=useSortable({id:asset.id,disabled})
  return <li ref={setNodeRef} className="order-row" data-selected={selected} style={{transform:CSS.Transform.toString(transform),transition,zIndex:isDragging?1:undefined}}>
    <button type="button" className="order-handle" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`拖动${label}`}><GripVertical size={18}/></button>
    <button type="button" className="order-choice" aria-pressed={selected} onClick={select} disabled={disabled}>{asset.refs[0]&&<img src={thumb(asset.refs[0])} alt="" loading="lazy"/>}<span>{label}</span></button>
  </li>
}
export function AssetOrder({axis,assets,labels,save,close}:{axis:Axis;assets:Asset[];labels:ReadonlyMap<string,string>;save:(original:string[],ids:string[])=>Promise<void>;close:()=>void}){
  const [initial]=useState(()=>assets),[original]=useState(()=>initial.map(a=>a.id)),[ids,setIds]=useState(original),[selected,setSelected]=useState(original[0]),[position,setPosition]=useState('1')
  const [items]=useState(()=>new Map(initial.map(a=>[a.id,a]))),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const sensors=useSensors(useSensor(PointerSensor,{activationConstraint:{distance:5}}),useSensor(KeyboardSensor,{coordinateGetter:sortableKeyboardCoordinates}))
  const move=(id:string,to:number)=>{setIds(arrayMove(ids,ids.indexOf(id),to));setSelected(id);setPosition(String(to+1))}
  const dest=Number(position)-1
  return <><DialogHeader><DialogTitle>{axisName[axis]}排序</DialogTitle><DialogDescription>拖动手柄，或选中一项后移到指定位置。</DialogDescription></DialogHeader>
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({active,over})=>{if(over&&!busy)move(String(active.id),ids.indexOf(String(over.id)))}}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}><ol className="order-list">{ids.map((id,i)=><OrderRow key={id} asset={items.get(id)!} label={labels.get(id)??axisName[axis]} disabled={busy} selected={id===selected} select={()=>{setSelected(id);setPosition(String(i+1))}}/>)}</ol></SortableContext>
    </DndContext>
    <form className="flex items-center gap-2" onSubmit={e=>{e.preventDefault();if(Number.isInteger(dest)&&dest>=0&&dest<ids.length)move(selected,dest)}}><label>移到第 <input aria-label="目标位置" className="w-16 rounded border px-1" type="number" min={1} max={ids.length} required value={position} onChange={e=>setPosition(e.target.value)}/> 位</label><Button size="sm" variant="outline" disabled={busy||dest===ids.indexOf(selected)}>移动</Button></form>
    {error&&<p role="alert" className="job-error">{error}</p>}<DialogFooter><Button variant="outline" disabled={busy} onClick={close}>取消</Button><Button disabled={busy||ids.every((id,i)=>id===original[i])} onClick={async()=>{setBusy(true);try{await save(original,ids);close()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>保存顺序</Button></DialogFooter></>
}
