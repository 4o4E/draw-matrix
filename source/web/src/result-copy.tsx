import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'

async function imagePng(src: string) {
  const response = await fetch(src)
  if (!response.ok) throw new Error(`图片读取失败：${response.status}`)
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
  const [status, setStatus] = useState<'ready'|'copied'|'error'>('ready')
  async function copy() {
    try {
      // 在用户点击期间先提交写入请求；图片可以稍后完成解码。
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': imagePng(src) })])
      setStatus('copied')
    } catch { setStatus('error') }
  }
  return <><Button type="button" size="icon-sm" variant="ghost" title="复制图片" aria-label={`复制图片：${label}`} onClick={copy} onBlur={()=>setStatus('ready')}>{status==='copied' ? <Check/> : <Copy/>}</Button><span role="status" className={status==='error' ? 'copy-error' : 'sr-only'}>{status==='copied' ? '已复制图片' : status==='error' ? '复制失败，请检查浏览器剪贴板权限。' : ''}</span></>
}
