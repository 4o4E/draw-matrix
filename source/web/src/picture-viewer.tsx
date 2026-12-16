import {useMemo,useState,type ReactNode} from 'react'
import {useLightboxState} from 'yet-another-react-lightbox'
import {ImageGallery,type GallerySlide} from './image-gallery'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Picture } from './matrix'
import { RequestContext } from './request-context'


function HistoryPane({slides}:{slides:GallerySlide[]}){
  const {currentIndex}=useLightboxState(),[expanded,setExpanded]=useState(false)
  const id=slides[currentIndex].jobId
  return <aside className="history-pane" aria-label="生成上下文" data-expanded={expanded} onPointerDown={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation()}}>
    <h2>生成上下文</h2><Button className="history-toggle" variant="outline" size="sm" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起上下文':'生成上下文'}</Button>
    <div className="history-scroll">{id!=null?<RequestContext key={id} jobId={id}/>:<p>这张旧图没有可核对的生成记录。</p>}</div>
  </aside>
}


type Props = { pictures: Picture[]; cell: string; navigation:ReactNode; deleteOnly: boolean; remove: (id:string) => Promise<void>; close: () => void }

export function PictureViewer({ pictures:initial, cell, navigation, deleteOnly, remove, close }: Props) {
  const [pictures,setPictures]=useState(initial),[deleting,setDeleting]=useState(false),[error,setError]=useState('')
  // 结果按生成先后追加。刚打开看最新；从删除确认返回时看原图或邻图。
  const [index, setIndex] = useState(Math.max(0,pictures.length - 1))
  const [source,setSource]=useState(initial)
  if(source!==initial){setSource(initial);setPictures(initial);setIndex(Math.max(0,initial.length-1))}
  const [confirming, setConfirming] = useState(deleteOnly)
  const slides = useMemo(()=>pictures.map(({src,jobId,videoSrc}, i)=>({src,jobId,videoSrc,alt:`${cell} · 图 ${i+1}`})),[pictures,cell])
  if (!confirming) return <ImageGallery slides={slides} index={index} close={close} navigation={navigation} history={slides.length>0&&<HistoryPane slides={slides}/>} requestDelete={i=>{setIndex(i);setConfirming(true)}}/>

  const picture = pictures[index]
  const cancel = () => {if(!deleting){setError('');if(deleteOnly)close();else setConfirming(false)}}
  async function confirm() {
    setDeleting(true);setError('')
    try {
      await remove(picture.id)
      if (deleteOnly) { close(); return }
      setPictures(pictures.filter(p=>p.id!==picture.id)); setIndex(Math.max(0,Math.min(index,pictures.length-2)));setConfirming(false)
    } catch(e){setError(e instanceof Error?e.message:'删除失败')}
    finally{setDeleting(false)}
  }
  return <Dialog open onOpenChange={open=>{if(!open)cancel()}}><DialogContent>
    <DialogHeader><DialogTitle>删除这张图片？</DialogTitle><DialogDescription>{cell} · 图 {index+1}。其他图片会保留。</DialogDescription></DialogHeader>
    <img className="delete-preview" src={picture.src} alt={`${cell} · 图 ${index+1}`}/>
    {error && <p className="job-error" role="alert">{error}</p>}<DialogFooter><Button variant="outline" disabled={deleting} onClick={cancel}>取消</Button><Button variant="destructive" disabled={deleting} onClick={confirm}>确认删除</Button></DialogFooter>
  </DialogContent></Dialog>
}
