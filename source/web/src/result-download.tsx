import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ResultDownload({src,label}:{src:string;label:string}) {
  return <Button asChild size="icon-sm" variant="ghost"><a href={src} download title="下载图片" aria-label={`下载：${label}`}><Download/></a></Button>
}
