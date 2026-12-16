import {useRef,type PointerEvent} from 'react'

// 只在表格收到的单指横滑切列。保留浏览器的纵滚、双指缩放及预览自己的翻图手势。
export function useRoleSwipe(){
  const start=useRef<{id:number;x:number;y:number}|null>(null),blockClick=useRef(false)
  return (switchBy:(delta:number)=>void)=>({
    onPointerDownCapture:(e:PointerEvent)=>{blockClick.current=false;start.current=e.pointerType==='touch'&&e.isPrimary?{id:e.pointerId,x:e.clientX,y:e.clientY}:null},
    onPointerCancel:()=>{start.current=null},
    onPointerUpCapture:(e:PointerEvent)=>{const p=start.current;start.current=null;if(!p||p.id!==e.pointerId)return
      const dx=e.clientX-p.x,dy=e.clientY-p.y
      if(Math.abs(dx)>=48&&Math.abs(dx)>Math.abs(dy)*1.5){blockClick.current=true;switchBy(dx<0?1:-1)}},
    onClickCapture:(e:React.MouseEvent)=>{if(blockClick.current&&e.detail!==0){blockClick.current=false;e.preventDefault();e.stopPropagation()}}
  })
}
