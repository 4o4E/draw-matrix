import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ResultDownload({src,label}:{src:string;label:string}) {
  const title=src.endsWith('.mp4')?'下载 MP4':'下载图片'
  return <Button asChild size="icon-sm" variant="ghost"><a href={src} download title={title} aria-label={`${title}：${label}`}><Download/></a></Button>
}
