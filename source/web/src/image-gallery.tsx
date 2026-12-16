import {useEffect,useRef,useState,type ReactNode} from 'react'
import Lightbox,{useController,useLightboxState} from 'yet-another-react-lightbox'
import 'yet-another-react-lightbox/styles.css'
import {ChevronLeft,ChevronRight,Film,Trash2,X} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {ResultCopy} from './result-copy'
import {ResultDownload} from './result-download'

export type GallerySlide={src:string;alt:string;jobId?:number|null;videoSrc?:string|null}
type Actions={slides:GallerySlide[];requestDelete?:(index:number)=>void}
function ViewerActions({ slides,requestDelete,video,toggleVideo }: Actions & {video:GallerySlide|null;toggleVideo:(slide:GallerySlide|null)=>void}) {
  const { currentIndex } = useLightboxState()
  const {prev,next,close,subscribeSensors}=useController()
  useEffect(()=>{
    if(slides.length<2)return
    let last=0,direction=0
    return subscribeSensors('onWheel',event=>{
      if(event.ctrlKey || Math.abs(event.deltaY)<=Math.abs(event.deltaX))return
      const sign=Math.sign(event.deltaY),time=event.timeStamp
      // 限制连续滚动的翻页速度；反向滚动立即响应。
      if(direction===sign && time-last<160)return
      last=time;direction=sign
      if(sign<0)prev();else next()
    })
  },[slides.length,prev,next,subscribeSensors])
  const slide=slides[currentIndex]
  if(!slide)return <div className="viewer-actions"><Button size="icon-sm" variant="ghost" aria-label="关闭预览" onClick={close}><X/></Button></div>
  const {src,alt:label}=slide,playing=slide===video
  const toggleLabel=playing?'返回 GIF':'查看原视频'
  return <div className="viewer-actions" role="group" aria-label="图片操作">
    {slides.length>1 && <Button size="icon-sm" variant="ghost" title="上一张" aria-label="上一张" onClick={()=>prev()}><ChevronLeft/></Button>}
    <span className="viewer-count" aria-live="polite">{currentIndex+1} / {slides.length}</span>
    {slides.length>1 && <Button size="icon-sm" variant="ghost" title="下一张" aria-label="下一张" onClick={()=>next()}><ChevronRight/></Button>}
    {slide.videoSrc && <Button size="icon-sm" variant="ghost" title={toggleLabel} aria-label={toggleLabel} aria-pressed={playing} onClick={()=>toggleVideo(playing?null:slide)}><Film/></Button>}
    {!playing && <ResultCopy key={src} src={src} label={label}/>}
    <ResultDownload src={playing?slide.videoSrc!:src} label={label}/>
    {requestDelete && <Button size="icon-sm" variant="ghost" title="删除图片" aria-label={`删除：${label}`} onClick={()=>requestDelete(currentIndex)}><Trash2/></Button>}
    <Button size="icon-sm" variant="ghost" title="关闭预览" aria-label="关闭预览" onClick={close}><X/></Button>
  </div>
}
export function ImageGallery({slides,index,requestDelete,close,history,navigation,root,preferVideo=false}:Actions & {index:number;close:()=>void;history?:ReactNode;navigation?:ReactNode;root?:HTMLElement;preferVideo?:boolean}) {
  const tap=useRef<{x:number;y:number}|null>(null)
  const [video,setVideo]=useState<GallerySlide|null>(preferVideo&&slides[index].videoSrc?slides[index]:null)
  return <Lightbox open portal={{root}} className={`picture-viewer${history?' with-history':''}`} close={close} index={index} slides={slides}
    controller={{aria:true,closeOnBackdropClick:true,touchAction:'pan-y'}}
    carousel={{imageProps:{
      onPointerDown:e=>{tap.current=e.isPrimary && e.button===0?{x:e.clientX,y:e.clientY}:null},
      onPointerMove:e=>{const p=tap.current;if(p && Math.hypot(e.clientX-p.x,e.clientY-p.y)>6)tap.current=null},
      onPointerCancel:()=>{tap.current=null}
    }}}
    on={{click:()=>{if(tap.current){tap.current=null;close()}},view:({index:i})=>setVideo(preferVideo&&slides[i].videoSrc?slides[i]:null)}}
    labels={{ Previous:'上一张', Next:'下一张', Close:'关闭预览' }}
    render={{buttonPrev:()=>null,buttonNext:()=>null,controls:history||navigation?()=><>{navigation}{history}{!slides.length&&<button type="button" className="empty-cell-preview" aria-label="此格暂无成图，关闭预览" onClick={close}>此格暂无成图</button>}</>:undefined,
      slide:({slide,offset})=>offset===0 && slide===video && video.videoSrc
        ? <video className="viewer-video" aria-label={video.alt} src={video.videoSrc} controls playsInline autoPlay onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation()}}/>:null}}
    toolbar={{buttons:[<ViewerActions key="actions" slides={slides} requestDelete={requestDelete} video={video} toggleVideo={setVideo}/>]}}/>
}
