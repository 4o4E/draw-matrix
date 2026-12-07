import { useEffect, useMemo, useRef, useState } from 'react'
import Lightbox, { useController, useLightboxState } from 'yet-another-react-lightbox'
import 'yet-another-react-lightbox/styles.css'
import { ChevronLeft, ChevronRight, Film, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ResultCopy } from './result-copy'
import { ResultDownload } from './result-download'
import type { Picture } from './matrix'
import { RequestContext } from './request-context'

type GallerySlide = { src:string; alt:string; jobId?:number|null; videoSrc?:string|null }
type Actions = { slides:GallerySlide[]; requestDelete?: (index:number) => void; openVideo?: (index:number)=>void }

function ViewerActions({ slides, requestDelete,openVideo }: Actions) {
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
  const {src,alt:label} = slides[currentIndex]
  return <div className="viewer-actions" role="group" aria-label="图片操作">
    {slides.length>1 && <Button size="icon-sm" variant="ghost" title="上一张" aria-label="上一张" onClick={()=>prev()}><ChevronLeft/></Button>}
    <span className="viewer-count" aria-live="polite">{currentIndex+1} / {slides.length}</span>
    {slides.length>1 && <Button size="icon-sm" variant="ghost" title="下一张" aria-label="下一张" onClick={()=>next()}><ChevronRight/></Button>}
    {slides[currentIndex].videoSrc && openVideo && <Button size="icon-sm" variant="ghost" title="查看原视频" aria-label="查看原视频" onClick={()=>openVideo(currentIndex)}><Film/></Button>}
    <ResultCopy key={src} src={src} label={label}/>
    <ResultDownload src={src} label={label}/>
    {requestDelete && <Button size="icon-sm" variant="ghost" title="删除图片" aria-label={`删除：${label}`} onClick={()=>requestDelete(currentIndex)}><Trash2/></Button>}
    <Button size="icon-sm" variant="ghost" title="关闭预览" aria-label="关闭预览" onClick={close}><X/></Button>
  </div>
}

function HistoryPane({slides}:{slides:GallerySlide[]}){
  const {currentIndex}=useLightboxState(),[expanded,setExpanded]=useState(false)
  const id=slides[currentIndex].jobId
  return <aside className="history-pane" aria-label="生成上下文" data-expanded={expanded} onPointerDown={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation()}}>
    <h2>生成上下文</h2><Button className="history-toggle" variant="outline" size="sm" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起上下文':'生成上下文'}</Button>
    <div className="history-scroll">{id!=null?<RequestContext key={id} jobId={id}/>:<p>这张旧图没有可核对的生成记录。</p>}</div>
  </aside>
}

export function ImageGallery({slides,index,requestDelete,openVideo,close}:Actions & {index:number;close:()=>void}) {
  const tap=useRef<{x:number;y:number}|null>(null)
  const history=slides[0]?.jobId!==undefined
  return <Lightbox open className={`picture-viewer${history?' with-history':''}`} close={close} index={index} slides={slides}
    controller={{ aria:true, preventDefaultWheelY:true }}
    carousel={{imageProps:{
      onPointerDown:e=>{tap.current=e.isPrimary && e.button===0?{x:e.clientX,y:e.clientY}:null},
      onPointerMove:e=>{const p=tap.current;if(p && Math.hypot(e.clientX-p.x,e.clientY-p.y)>6)tap.current=null},
      onPointerCancel:()=>{tap.current=null}
    }}}
    on={{click:()=>{if(tap.current){tap.current=null;close()}}}}
    labels={{ Previous:'上一张', Next:'下一张', Close:'关闭预览' }}
    render={{ buttonPrev:()=>null, buttonNext:()=>null,controls:history?()=> <HistoryPane slides={slides}/>:undefined }}
    toolbar={{buttons:[<ViewerActions key="actions" slides={slides} requestDelete={requestDelete} openVideo={openVideo}/>]}}/>
}

type Props = { pictures: Picture[]; cell: string; deleteOnly: boolean; remove: (id:string) => Promise<void>; close: () => void }

export function PictureViewer({ pictures:initial, cell, deleteOnly, remove, close }: Props) {
  const [pictures,setPictures]=useState(initial),[deleting,setDeleting]=useState(false),[error,setError]=useState('')
  // 结果按生成先后追加。刚打开看最新；从删除确认返回时看原图或邻图。
  const [index, setIndex] = useState(pictures.length - 1)
  const [confirming, setConfirming] = useState(deleteOnly)
  const [original,setOriginal]=useState(false)
  const slides = useMemo(()=>pictures.map(({src,jobId,videoSrc}, i)=>({src,jobId,videoSrc,alt:`${cell} · 图 ${i+1}`})),[pictures,cell])
  if(original)return <Dialog open onOpenChange={open=>{if(!open)setOriginal(false)}}><DialogContent className="max-h-[94dvh] sm:max-w-3xl"><DialogHeader><DialogTitle>原视频</DialogTitle><DialogDescription>{slides[index].alt}</DialogDescription></DialogHeader>
    <video className="max-h-[70dvh] w-full" controls playsInline autoPlay src={slides[index].videoSrc!}/><DialogFooter><Button variant="outline" onClick={()=>setOriginal(false)}>返回预览</Button><Button asChild><a href={slides[index].videoSrc!} download>下载 MP4</a></Button></DialogFooter></DialogContent></Dialog>
  if (!confirming) return <ImageGallery slides={slides} index={index} close={close} openVideo={i=>{setIndex(i);setOriginal(true)}} requestDelete={i=>{setIndex(i);setConfirming(true)}}/>

  const picture = pictures[index]
  const cancel = () => {if(!deleting){setError('');if(deleteOnly)close();else setConfirming(false)}}
  async function confirm() {
    setDeleting(true);setError('')
    try {
      await remove(picture.id)
      if (deleteOnly || pictures.length === 1) { close(); return }
      setPictures(pictures.filter(p=>p.id!==picture.id)); setIndex(Math.min(index, pictures.length-2));setConfirming(false)
    } catch(e){setError(e instanceof Error?e.message:'删除失败')}
    finally{setDeleting(false)}
  }
  return <Dialog open onOpenChange={open=>{if(!open)cancel()}}><DialogContent>
    <DialogHeader><DialogTitle>删除这张图片？</DialogTitle><DialogDescription>{cell} · 图 {index+1}。其他图片会保留。</DialogDescription></DialogHeader>
    <img className="delete-preview" src={picture.src} alt={`${cell} · 图 ${index+1}`}/>
    {error && <p className="job-error" role="alert">{error}</p>}<DialogFooter><Button variant="outline" disabled={deleting} onClick={cancel}>取消</Button><Button variant="destructive" disabled={deleting} onClick={confirm}>确认删除</Button></DialogFooter>
  </DialogContent></Dialog>
}
