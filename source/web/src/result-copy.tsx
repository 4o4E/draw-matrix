import { useState } from 'react'
import { Copy } from 'lucide-react'
import {toast} from 'sonner'
import { Button } from '@/components/ui/button'

async function imagePng(src: string) {
  const response = await fetch(src)
  if (!response.ok) throw new Error(`原图加载失败（HTTP ${response.status}）`)
  const blob = await response.blob()
  if (blob.type === 'image/png') return blob
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(data=>data?resolve(data):reject(new Error('无法编码 PNG')),'image/png'))
  } finally { URL.revokeObjectURL(url) }
}

export function ResultCopy({ src, label }: { src: string; label: string }) {
  const [copying,setCopying]=useState(false)
  const title=src.endsWith('.gif')?'复制静态帧':'复制图片'
  async function copy() {
    setCopying(true)
    const notice=toast.loading('正在加载原图…',{description:label})
    try {
      // 不先 await 下载：Safari 等浏览器要求在用户点击的同一轮发起剪贴板写入。
      await navigator.clipboard.write([new ClipboardItem({'image/png':imagePng(src)})])
      toast.success('复制完成',{id:notice,description:label,duration:2500})
    } catch(e){
      const reason=e instanceof Error&&e.name==='NotAllowedError'?'请允许浏览器写入剪贴板。':e instanceof Error?e.message:'未能读取原图或写入剪贴板。'
      toast.error('复制失败',{id:notice,description:reason,duration:5000})
    }finally{setCopying(false)}
  }
  return <Button type="button" size="icon-sm" variant="ghost" title={title} disabled={copying} aria-label={`${title}：${label}`} onClick={copy}><Copy/></Button>
}
