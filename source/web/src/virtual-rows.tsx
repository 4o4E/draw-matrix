import {useCallback,useImperativeHandle,useLayoutEffect,useRef,useState,type ReactNode,type Ref} from 'react'
import {useVirtualizer} from '@tanstack/react-virtual'
import type {Asset} from './matrix'

export type VirtualRowsHandle = { scrollToBottom: () => void }

export function VirtualRows({actions,columns,children,ref}:{actions:Asset[];columns:number;children:(action:Asset)=>ReactNode;ref?:Ref<VirtualRowsHandle>}){
  const body=useRef<HTMLTableSectionElement>(null)
  const [header,setHeader]=useState(0)
  useLayoutEffect(()=>{
    const head=body.current!.closest('table')!.tHead!
    const measure=()=>setHeader(head.getBoundingClientRect().height)
    measure();const observer=new ResizeObserver(measure);observer.observe(head);return()=>observer.disconnect()
  },[])
  const key=useCallback((i:number)=>actions[i].id,[actions])
  const rows=useVirtualizer<HTMLDivElement,HTMLTableRowElement>({count:actions.length,getItemKey:key,getScrollElement:()=>body.current?.closest<HTMLDivElement>('.viewport')??null,estimateSize:()=>224,overscan:2,scrollMargin:header})
  useImperativeHandle(ref,()=>({
    scrollToBottom(){
      if(!actions.length)return
      rows.scrollToIndex(actions.length-1,{align:'end'})
      // 虚拟行首次挂载后才会测得真实行高，连补两帧对齐到底部。
      requestAnimationFrame(()=>{
        const el=body.current?.closest<HTMLDivElement>('.viewport')
        if(el)el.scrollTop=el.scrollHeight
        requestAnimationFrame(()=>{if(el)el.scrollTop=el.scrollHeight})
      })
    }
  }),[actions.length,rows])
  const visible=rows.getVirtualItems()
  const spacer=(height:number)=>height>0?<tr aria-hidden="true" className="row-spacer"><td colSpan={columns+1} style={{height}}/></tr>:null
  return <tbody ref={body}>{visible.length>0&&spacer(visible[0].start-header)}{visible.map(row=><tr key={actions[row.index].id} ref={rows.measureElement} data-index={row.index} aria-rowindex={row.index+2}>{children(actions[row.index])}</tr>)}{visible.length>0&&spacer(rows.getTotalSize()+header-visible[visible.length-1].end)}</tbody>
}
