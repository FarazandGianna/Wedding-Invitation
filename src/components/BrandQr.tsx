import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'

/**
 * Branded QR card for the invitation link.
 *
 * Follows the invitation's visual language: deep wine modules on a cream
 * card, a double gold rule inset from the edge, the FG monogram held in a
 * clear centre panel, and the couple's names set in the display serif.
 * Error correction is set to "H" so the centre monogram cannot break scans.
 */

const WINE = '#360b14'
const CREAM = '#f0e2d0'
const GOLD = '#c9a877'

const CARD = 1080
const QR_SIZE = 640

export interface BrandQrProps {
  url: string
  names?: string
  caption?: string
  className?: string
  onReady?: (src: string) => void
}

async function drawCard(url: string, names: string, caption: string): Promise<string> {
  if (document.fonts?.ready) await document.fonts.ready

  const qrCanvas = document.createElement('canvas')
  await QRCode.toCanvas(qrCanvas, url, {
    errorCorrectionLevel: 'H',
    margin: 1,
    width: QR_SIZE,
    color: { dark: WINE, light: CREAM }
  })

  const canvas = document.createElement('canvas')
  canvas.width = CARD
  canvas.height = CARD
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')

  // Cream field and double gold rule.
  ctx.fillStyle = CREAM
  ctx.fillRect(0, 0, CARD, CARD)
  ctx.strokeStyle = GOLD
  ctx.lineWidth = 2
  ctx.strokeRect(40, 40, CARD - 80, CARD - 80)
  ctx.lineWidth = 1
  ctx.strokeRect(56, 56, CARD - 112, CARD - 112)

  // QR block, optically centred a little above middle to leave room for type.
  const qrX = (CARD - QR_SIZE) / 2
  const qrY = 200
  ctx.drawImage(qrCanvas, qrX, qrY, QR_SIZE, QR_SIZE)

  // Monogram seated in a clear cream panel at the centre of the code.
  const panel = 150
  const cx = CARD / 2
  const cy = qrY + QR_SIZE / 2
  ctx.fillStyle = CREAM
  ctx.fillRect(cx - panel / 2, cy - panel / 2, panel, panel)
  ctx.strokeStyle = GOLD
  ctx.lineWidth = 1
  ctx.strokeRect(cx - panel / 2, cy - panel / 2, panel, panel)

  try {
    const monogram = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('monogram'))
      img.src = `${import.meta.env.BASE_URL}monogram.png`
    })
    const mh = panel - 26
    const mw = (monogram.naturalWidth / monogram.naturalHeight) * mh
    ctx.drawImage(monogram, cx - mw / 2, cy - mh / 2, mw, mh)
  } catch {
    /* A missing monogram should never block the QR itself. */
  }

  // Names in the display serif, then a small tracked caption.
  ctx.textAlign = 'center'
  ctx.fillStyle = WINE
  ctx.font = '600 52px "Cormorant Garamond", Georgia, serif'
  ctx.fillText(names, cx, qrY + QR_SIZE + 96)

  ctx.fillStyle = 'rgba(54, 11, 20, 0.72)'
  ctx.font = '500 20px "Jost", "Helvetica Neue", Arial, sans-serif'
  const tracked = caption.toUpperCase().split('').join(' ')
  ctx.fillText(tracked, cx, qrY + QR_SIZE + 140)

  return canvas.toDataURL('image/png')
}

export default function BrandQr({
  url,
  names = 'Gianna & Faraz',
  caption = 'Scan to open the invitation',
  className,
  onReady
}: BrandQrProps) {
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = useRef(url)
  const ready = useRef(onReady)
  ready.current = onReady

  useEffect(() => {
    current.current = url
    let cancelled = false
    setError(null)
    drawCard(url, names, caption)
      .then((data) => {
        if (!cancelled && current.current === url) {
          setSrc(data)
          ready.current?.(data)
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not generate the code.')
      })
    return () => {
      cancelled = true
    }
  }, [url, names, caption])

  return (
    <div className={className}>
      <div className="border border-line/30 bg-ink/[0.04] p-4">
        {error ? (
          <p className="py-10 text-center text-xs text-rose-300">{error}</p>
        ) : src ? (
          <img src={src} alt={`QR code linking to ${url}`} className="mx-auto w-full max-w-[320px]" />
        ) : (
          <p className="py-16 text-center text-[11px] uppercase tracking-widest2 text-clay">Building code…</p>
        )}
      </div>
    </div>
  )
}

export function downloadQr(dataUrl: string, filename = 'wedding-invitation-qr.png') {
  const link = document.createElement('a')
  link.href = dataUrl
  link.download = filename
  link.click()
}
