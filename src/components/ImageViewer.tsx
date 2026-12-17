import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { isElectron, isMac, trafficLightInset } from '@/lib/runtime'
import { useT } from '@/lib/i18n'
import { claimHardwareBack } from '@/next/hardwareBack'
import { ICopy, IDownload, IRefresh, IX, IZoomIn, IZoomOut } from '@/next/ui/icons'

// Electron's hidden titlebar (mac) is 44px tall and marked as a drag region.
// The portal renders on top of it, but the OS still treats those pixels as
// draggable — anything we put up there is unclickable. Push past the titlebar
// vertically; on mac also indent past the native traffic-light cluster so the
// filename chip doesn't crowd them.
const TOP_OFFSET = isElectron ? 56 : 20
const LEFT_OFFSET = isElectron && isMac ? trafficLightInset + 12 : 20

// `no-drag` on the modal root makes every pixel inside the viewer receive
// clicks normally, even where it overlays the titlebar's drag region.
const noDrag: CSSProperties = isElectron
  ? ({ WebkitAppRegion: 'no-drag' } as CSSProperties)
  : {}

interface ImageViewerProps {
  src: string
  name: string
  onClose: () => void
}

const MIN_SCALE = 0.1
const MAX_SCALE = 12

export function ImageViewer({ src, name, onClose }: ImageViewerProps) {
  const t = useT()
  const [scale, setScale] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const dragStart = useRef({ x: 0, y: 0, px: 0, py: 0 })
  const imgRef = useRef<HTMLImageElement | null>(null)

  const reset = useCallback(() => {
    setScale(1)
    setPos({ x: 0, y: 0 })
  }, [])

  const zoomBy = useCallback((factor: number) => {
    setScale((s) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, s * factor)))
  }, [])

  const flashToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 1600)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === '+' || e.key === '=') zoomBy(1.25)
      else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.25)
      else if (e.key === '0') reset()
    }
    window.addEventListener('keydown', onKey)
    const releaseBack = claimHardwareBack(() => { onClose(); return true })
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      releaseBack()
      document.body.style.overflow = prevOverflow
    }
  }, [onClose, zoomBy, reset])

  // Wheel zoom anchored at cursor — the pixel under the pointer stays put as
  // scale changes, which matches native viewers (Preview, Photoshop).
  const onWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const cx = e.clientX - (rect.left + rect.width / 2)
    const cy = e.clientY - (rect.top + rect.height / 2)
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor))
    const ratio = next / scale
    setPos({ x: pos.x + cx * (1 - ratio), y: pos.y + cy * (1 - ratio) })
    setScale(next)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (e.button !== 0) return
    setDragging(true)
    dragStart.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragging) return
    const dx = e.clientX - dragStart.current.x
    const dy = e.clientY - dragStart.current.y
    setPos({ x: dragStart.current.px + dx, y: dragStart.current.py + dy })
  }
  const onPointerUp = () => setDragging(false)

  const download = async () => {
    try {
      const res = await fetch(src)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name || t('imageView.fileFallback')
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      flashToast(t('imageView.downloaded'))
    } catch {
      window.open(src, '_blank', 'noopener,noreferrer')
    }
  }

  // Clipboard image-write requires PNG on Chromium; convert via <canvas> if
  // the source is JPEG/WebP/etc. Falls back to copying the URL as a string.
  const copy = async () => {
    try {
      const res = await fetch(src)
      const blob = await res.blob()
      const pngBlob = blob.type === 'image/png' ? blob : await toPng(blob)
      // ClipboardItem and navigator.clipboard.write may be missing in older
      // environments (or in non-secure contexts) — guard before using.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
        flashToast(t('imageView.copied'))
        return
      }
      throw new Error('Clipboard API unavailable')
    } catch {
      try {
        await navigator.clipboard.writeText(src)
        flashToast(t('imageView.copiedUrl'))
      } catch {
        flashToast(t('imageView.copyFailed'))
      }
    }
  }

  const node = (
    <div className="nx-viewer" style={noDrag} onClick={onClose}>
      <img
        ref={imgRef}
        src={src}
        alt={name}
        draggable={false}
        onClick={(e) => e.stopPropagation()}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          e.stopPropagation()
          if (scale === 1) zoomBy(2)
          else reset()
        }}
        style={{
          transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})`,
          transition: dragging ? 'none' : 'transform 0.12s ease-out',
          maxWidth: '92vw',
          maxHeight: '88vh',
          cursor: dragging ? 'grabbing' : 'grab',
          userSelect: 'none',
          touchAction: 'none',
          willChange: 'transform',
        }}
      />

      <Toolbar
        scale={scale}
        onZoomIn={() => zoomBy(1.25)}
        onZoomOut={() => zoomBy(1 / 1.25)}
        onReset={reset}
        onCopy={copy}
        onDownload={download}
        onClose={onClose}
      />

      {name && (
        <div className="nx-viewer__name nx-mono" style={{ top: TOP_OFFSET, left: LEFT_OFFSET, ...noDrag }} onClick={(e) => e.stopPropagation()}>
          {name}
        </div>
      )}

      {toast && (
        <div className="nx-viewer__toast" role="status" onClick={(e) => e.stopPropagation()}>
          {toast}
        </div>
      )}
    </div>
  )

  return createPortal(node, document.body)
}

function Toolbar({
  scale, onZoomIn, onZoomOut, onReset, onCopy, onDownload, onClose,
}: {
  scale: number
  onZoomIn: () => void
  onZoomOut: () => void
  onReset: () => void
  onCopy: () => void
  onDownload: () => void
  onClose: () => void
}) {
  const t = useT()
  return (
    <div className="nx-viewer__bar" style={{ top: TOP_OFFSET, ...noDrag }} onClick={(e) => e.stopPropagation()}>
      <ToolBtn title={t('imageView.zoomOut')} onClick={onZoomOut}><IZoomOut /></ToolBtn>
      <span className="nx-viewer__scale nx-mono">{Math.round(scale * 100)}%</span>
      <ToolBtn title={t('imageView.zoomIn')} onClick={onZoomIn}><IZoomIn /></ToolBtn>
      <ToolBtn title={t('imageView.reset')} onClick={onReset}><IRefresh /></ToolBtn>
      <span className="nx-viewer__sep" aria-hidden="true" />
      <ToolBtn title={t('imageView.copyImage')} onClick={onCopy}><ICopy /></ToolBtn>
      <ToolBtn title={t('imageView.download')} onClick={onDownload}><IDownload /></ToolBtn>
      <span className="nx-viewer__sep" aria-hidden="true" />
      <ToolBtn title={t('imageView.close')} onClick={onClose}><IX /></ToolBtn>
    </div>
  )
}

function ToolBtn({ children, title, onClick }: {
  children: React.ReactNode
  title: string
  onClick: () => void
}) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} className="nx-viewer__btn">
      {children}
    </button>
  )
}

async function toPng(blob: Blob): Promise<Blob> {
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = reject
      el.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d unavailable')
    ctx.drawImage(img, 0, 0)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}
