import {useCallback,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {useVirtualizer} from '@tanstack/react-virtual'
import type {Asset} from './matrix'

export function VirtualRows({actions,columns,children}:{actions:Asset[];columns:number;children:(action:Asset)=>ReactNode}){
  const body=useRef<HTMLTableSectionElement>(null)
  const [header,setHeader]=useState(0)
  useLayoutEffect(()=>{
    const head=body.current!.closest('table')!.tHead!
    const measure=()=>setHeader(head.getBoundingClientRect().height)
    measure();const observer=new ResizeObserver(measure);observer.observe(head);return()=>observer.disconnect()
  },[])
  const key=useCallback((i:number)=>actions[i].id,[actions])
  const rows=useVirtualizer<HTMLDivElement,HTMLTableRowElement>({count:actions.length,getItemKey:key,getScrollElement:()=>body.current?.closest<HTMLDivElement>('.viewport')??null,estimateSize:()=>224,overscan:2,scrollMargin:header})
  const visible=rows.getVirtualItems()
  const spacer=(height:number)=>height>0?<tr aria-hidden="true" className="row-spacer"><td colSpan={columns+1} style={{height}}/></tr>:null
  return <tbody ref={body}>{visible.length>0&&spacer(visible[0].start-header)}{visible.map(row=><tr key={actions[row.index].id} ref={rows.measureElement} data-index={row.index} aria-rowindex={row.index+2}>{children(actions[row.index])}</tr>)}{visible.length>0&&spacer(rows.getTotalSize()+header-visible[visible.length-1].end)}</tbody>
}
