import { useState, type ReactNode } from 'react'
import { ChevronDown, RotateCcw } from 'lucide-react'
import { Popover } from 'radix-ui'
import { Button } from '@/components/ui/button'

const PRESETS = [1, 3, 5, 10] as const
const MAX_ATTEMPTS = 20

type RetryControlProps = {
  onRetry: (maxAttempts: number) => void | Promise<void>
  multi: boolean
  disabled?: boolean
  label?: string
  compact?: boolean
  variant?: 'default' | 'outline'
  size?: 'sm' | 'default'
}

export function RetryControl({
  onRetry,
  multi,
  disabled,
  label = '原词重试',
  compact = false,
  variant = 'outline',
  size = 'default',
}: RetryControlProps) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState('10')

  function trigger(attempts: number) {
    setOpen(false)
    void onRetry(attempts)
  }

  function submitCustom(e: React.FormEvent) {
    e.preventDefault()
    const parsed = Number(custom)
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_ATTEMPTS) return
    trigger(parsed)
  }

  const parsedCustom = Number(custom)
  const customValid = Number.isSafeInteger(parsedCustom) && parsedCustom >= 1 && parsedCustom <= MAX_ATTEMPTS

  function countMenu(triggerButton: ReactNode, align: 'start' | 'end') {
    return (
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>{triggerButton}</Popover.Trigger>
        <Popover.Portal>
          <Popover.Content className="retry-popover" side="bottom" align={align} sideOffset={4} collisionPadding={8}>
            <p className="retry-popover-title">原词重试次数（出图即停）</p>
            <div className="retry-presets">
              {PRESETS.map(n => (
                <Button key={n} type="button" size="xs" variant="outline" onClick={() => trigger(n)}>
                  重试 {n} 次
                </Button>
              ))}
            </div>
            <form className="retry-custom" onSubmit={submitCustom}>
              <input
                type="number"
                min={1}
                max={MAX_ATTEMPTS}
                step={1}
                aria-label="自定义重试次数"
                value={custom}
                onChange={e => setCustom(e.target.value)}
              />
              <Button type="submit" size="xs" disabled={!customValid}>开始</Button>
            </form>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    )
  }

  if (compact) {
    return (
      <span className="cell-retry-group">
        <button
          type="button"
          className="cell-retry"
          disabled={disabled}
          title={`${label}（1 次）`}
          onClick={() => trigger(1)}
        >
          <RotateCcw aria-hidden="true" />
          <span>{label}</span>
        </button>
        {multi && countMenu(
          <button
            type="button"
            className="cell-retry-more"
            disabled={disabled}
            aria-label="选择重试次数"
            title="选择重试次数（出图即停）"
          >
            <ChevronDown aria-hidden="true" />
          </button>,
          'start'
        )}
      </span>
    )
  }

  return (
    <span className="retry-split">
      <Button type="button" variant={variant} size={size} disabled={disabled} onClick={() => trigger(1)}>
        <RotateCcw data-icon="inline-start" />
        {label}
      </Button>
      {multi && countMenu(
        <Button
          type="button"
          variant={variant}
          size={size === 'sm' ? 'icon-sm' : 'icon'}
          disabled={disabled}
          aria-label="选择重试次数"
          title="选择重试次数（出图即停）"
        >
          <ChevronDown />
        </Button>,
        'end'
      )}
    </span>
  )
}
