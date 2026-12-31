import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  MdCheck,
  MdClose,
  MdContentCopy,
  MdDownload,
  MdKeyboardArrowDown,
  MdKeyboardArrowUp,
  MdSearch,
} from 'react-icons/md'
import { useSnapshot } from 'valtio'

import { useTranslation } from '../hooks'
import { PdfTab } from '../models'

// --- 1. PDF Hyperlink Layer (internal footnotes/TOC + external URLs) ---

interface LinkItem {
  id: string
  left: number
  top: number
  width: number
  height: number
  url?: string
  dest?: any
}

interface PdfLinkLayerProps {
  tab: PdfTab
  pageNum: number
  scale: number
  rotation: number
}

export const PdfLinkLayer: React.FC<PdfLinkLayerProps> = ({
  tab,
  pageNum,
  scale,
  rotation,
}) => {
  const { pdf } = useSnapshot(tab)
  const [links, setLinks] = useState<LinkItem[]>([])

  useEffect(() => {
    if (!pdf) return
    let cancelled = false

    void (async () => {
      try {
        const page = await pdf.getPage(pageNum)
        if (cancelled) return
        const vp = page.getViewport({ scale, rotation })
        const annots = await page.getAnnotations()
        if (cancelled || !Array.isArray(annots)) return

        const items: LinkItem[] = []
        for (let i = 0; i < annots.length; i++) {
          const a = annots[i]
          if (a?.subtype !== 'Link' || !Array.isArray(a.rect)) continue
          if (!a.url && !a.dest) continue
          const r = vp.convertToViewportRectangle(a.rect)
          const left = Math.min(r[0], r[2])
          const top = Math.min(r[1], r[3])
          const width = Math.abs(r[2] - r[0])
          const height = Math.abs(r[3] - r[1])
          if (width < 2 || height < 2) continue
          items.push({
            id: a.id ?? `${pageNum}-${i}`,
            left,
            top,
            width,
            height,
            url: a.url,
            dest: a.dest,
          })
        }
        setLinks(items)
      } catch {
        if (!cancelled) setLinks([])
      }
    })()

    return () => {
      cancelled = true
    }
  }, [pdf, pageNum, scale, rotation])

  if (!links.length) return null

  return (
    <div className="pdf-link-layer pointer-events-none absolute inset-0 z-[3]">
      {links.map((link) =>
        link.url ? (
          <a
            key={link.id}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            title={link.url}
            onMouseDown={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute rounded-sm transition-colors hover:bg-blue-500/20 hover:ring-1 hover:ring-blue-500/40"
            style={{
              left: link.left,
              top: link.top,
              width: link.width,
              height: link.height,
            }}
          />
        ) : (
          <button
            key={link.id}
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={async (e) => {
              e.stopPropagation()
              const targetPage = await tab.resolveDestPage(link.dest)
              if (targetPage) {
                tab.display(`page:${targetPage}`, true)
              }
            }}
            className="hover:bg-primary/20 hover:ring-primary/40 pointer-events-auto absolute cursor-pointer rounded-sm transition-colors hover:ring-1"
            style={{
              left: link.left,
              top: link.top,
              width: link.width,
              height: link.height,
            }}
          />
        ),
      )}
    </div>
  )
}

// --- 2. Non-destructive Search & Definition Highlight Overlay ---

interface HighlightBox {
  left: number
  top: number
  width: number
  height: number
  kind: 'search' | 'definition'
}

/**
 * Computes exact highlight rectangles inside a rendered PDF.js TextLayer
 * without mutating any TextLayer DOM nodes (preserving pixel-perfect selection).
 */
export function computeTextLayerHighlights(
  textLayerEl: HTMLElement,
  pageEl: HTMLElement,
  keyword: string,
  definitions: readonly string[],
): HighlightBox[] {
  const kw = keyword.trim().toLowerCase()
  const defs = definitions
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length >= 2)
  if (!kw && defs.length === 0) return []

  const pageRect = pageEl.getBoundingClientRect()
  if (!pageRect.width || !pageRect.height) return []

  // Collect all text nodes inside TextLayer
  const walker = document.createTreeWalker(textLayerEl, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; start: number; end: number }[] = []
  let fullLower = ''
  let n: Node | null
  while ((n = walker.nextNode())) {
    const text = n.nodeValue ?? ''
    if (!text) continue
    const start = fullLower.length
    fullLower += text.toLowerCase()
    nodes.push({ node: n as Text, start, end: fullLower.length })
  }
  if (!fullLower) return []

  const boxes: HighlightBox[] = []
  const range = document.createRange()

  const locateNode = (offset: number) => {
    let lo = 0
    let hi = nodes.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const entry = nodes[mid]!
      if (offset < entry.start) hi = mid - 1
      else if (offset >= entry.end) lo = mid + 1
      else return { node: entry.node, local: offset - entry.start }
    }
    return null
  }

  const collectTerm = (
    term: string,
    kind: 'search' | 'definition',
    maxHits: number,
  ) => {
    let idx = fullLower.indexOf(term)
    let count = 0
    while (idx !== -1 && count < maxHits) {
      const s = locateNode(idx)
      const e = locateNode(idx + term.length - 1)
      if (s && e) {
        try {
          range.setStart(s.node, s.local)
          range.setEnd(e.node, e.local + 1)
          const rects = range.getClientRects()
          for (let i = 0; i < rects.length; i++) {
            const r = rects[i]!
            if (r.width < 1 || r.height < 1) continue
            boxes.push({
              left: r.left - pageRect.left,
              top: r.top - pageRect.top,
              width: r.width,
              height: r.height,
              kind,
            })
          }
        } catch {
          // ignore range boundary edge cases
        }
      }
      count++
      idx = fullLower.indexOf(term, idx + term.length)
    }
  }

  if (kw) collectTerm(kw, 'search', 80)
  for (const def of defs) {
    collectTerm(def, 'definition', 25)
  }

  return boxes
}

export const PdfTextHighlights: React.FC<{ boxes: HighlightBox[] }> = ({
  boxes,
}) => {
  if (!boxes.length) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-[1]">
      {boxes.map((b, i) => (
        <div
          key={i}
          className={clsx(
            'absolute rounded-[2px]',
            b.kind === 'search'
              ? 'bg-amber-400/40 ring-1 ring-amber-500/60'
              : 'border-primary/70 bg-primary/10 border-b-2 border-dotted',
          )}
          style={{
            left: b.left,
            top: b.top,
            width: b.width,
            height: b.height,
          }}
        />
      ))}
    </div>
  )
}

// --- 3. Floating Ctrl+F Quick Find Bar ---

interface PdfQuickFindProps {
  tab: PdfTab
  onClose: () => void
}

export const PdfQuickFind: React.FC<PdfQuickFindProps> = ({ tab, onClose }) => {
  const { keyword, results } = useSnapshot(tab)
  const [draft, setDraft] = useState(keyword)
  const [matchCursor, setMatchCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const t = useTranslation('reader')

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  // Flatten all search match pages in order
  const flatPages = useMemo(() => {
    const pages: number[] = []
    if (!results) return pages
    for (const group of results) {
      const m = /^page:(\d+)$/.exec(group.id)
      const pageNum = m ? Number(m[1]) : 0
      const count = group.subitems?.length ?? 1
      for (let i = 0; i < count; i++) {
        if (pageNum > 0) pages.push(pageNum)
      }
    }
    return pages
  }, [results])

  useEffect(() => {
    setMatchCursor(0)
    if (flatPages.length > 0 && flatPages[0] !== tab.currentPage) {
      tab.display(`page:${flatPages[0]}`, false)
    }
  }, [flatPages, tab])

  const stepMatch = (dir: 1 | -1) => {
    if (!flatPages.length) return
    const next = (matchCursor + dir + flatPages.length) % flatPages.length
    setMatchCursor(next)
    const targetPage = flatPages[next]!
    if (targetPage !== tab.currentPage) {
      tab.display(`page:${targetPage}`, false)
    }
  }

  return (
    <div
      className="bg-surface/95 border-outline-variant/70 shadow-3 absolute right-4 top-3 z-40 flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 backdrop-blur-md"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <MdSearch size={17} className="text-outline shrink-0" />
      <input
        ref={inputRef}
        value={draft}
        onChange={(e) => {
          const val = e.target.value
          setDraft(val)
          tab.setKeyword(val)
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') {
            tab.setKeyword('')
            onClose()
          } else if (e.key === 'Enter') {
            e.preventDefault()
            stepMatch(e.shiftKey ? -1 : 1)
          }
        }}
        placeholder={t('find_placeholder')}
        className="text-on-surface placeholder:text-outline/60 w-44 bg-transparent text-xs outline-none"
      />
      {draft.trim() && (
        <span className="text-outline min-w-[44px] text-right font-mono text-[11px] tabular-nums">
          {flatPages.length > 0
            ? `${matchCursor + 1}/${flatPages.length}`
            : t('find_no_matches')}
        </span>
      )}
      <div className="bg-outline-variant/50 h-4 w-px" />
      <button
        type="button"
        disabled={flatPages.length === 0}
        onClick={() => stepMatch(-1)}
        className="text-on-surface-variant hover:bg-on-surface/5 rounded p-0.5 disabled:opacity-30"
      >
        <MdKeyboardArrowUp size={17} />
      </button>
      <button
        type="button"
        disabled={flatPages.length === 0}
        onClick={() => stepMatch(1)}
        className="text-on-surface-variant hover:bg-on-surface/5 rounded p-0.5 disabled:opacity-30"
      >
        <MdKeyboardArrowDown size={17} />
      </button>
      <button
        type="button"
        onClick={() => {
          tab.setKeyword('')
          onClose()
        }}
        className="text-outline hover:text-on-surface rounded p-0.5"
      >
        <MdClose size={16} />
      </button>
    </div>
  )
}

// --- 4. Zotero/Readwise-style Region Capture / Screenshot Snip Overlay ---

interface PdfSnipOverlayProps {
  wrapperRef: React.RefObject<HTMLDivElement>
  scrollContainerRef: React.RefObject<HTMLDivElement>
  bookTitle: string
  pageNum: number
  onDone: () => void
}

interface BoxRect {
  x: number
  y: number
  w: number
  h: number
}

export const PdfSnipOverlay: React.FC<PdfSnipOverlayProps> = ({
  wrapperRef,
  scrollContainerRef,
  bookTitle,
  pageNum,
  onDone,
}) => {
  const t = useTranslation('reader')
  const [box, setBox] = useState<BoxRect | null>(null)
  const [dragging, setDragging] = useState(false)
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const startRef = useRef<{ x: number; y: number } | null>(null)
  const blobRef = useRef<Blob | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (capturedUrl) URL.revokeObjectURL(capturedUrl)
    }
  }, [onDone, capturedUrl])

  const captureRegion = async (rect: BoxRect) => {
    const wrapper = wrapperRef.current
    const scrollEl = scrollContainerRef.current
    if (!wrapper || !scrollEl || rect.w < 8 || rect.h < 8) return

    const wRect = wrapper.getBoundingClientRect()
    const selLeft = wRect.left + rect.x
    const selTop = wRect.top + rect.y
    const selRight = selLeft + rect.w
    const selBottom = selTop + rect.h

    // Find intersecting PDF canvas
    const canvases = [
      ...scrollEl.querySelectorAll<HTMLCanvasElement>(
        '.pdf-page-container canvas',
      ),
    ]
    const targetCanvas = canvases.find((c) => {
      const cr = c.getBoundingClientRect()
      return (
        cr.right > selLeft &&
        cr.left < selRight &&
        cr.bottom > selTop &&
        cr.top < selBottom
      )
    })
    if (!targetCanvas) return

    const cr = targetCanvas.getBoundingClientRect()
    const ix0 = Math.max(selLeft, cr.left)
    const iy0 = Math.max(selTop, cr.top)
    const ix1 = Math.min(selRight, cr.right)
    const iy1 = Math.min(selBottom, cr.bottom)
    if (ix1 - ix0 < 4 || iy1 - iy0 < 4) return

    const scaleX = targetCanvas.width / cr.width
    const scaleY = targetCanvas.height / cr.height
    const sx = Math.round((ix0 - cr.left) * scaleX)
    const sy = Math.round((iy0 - cr.top) * scaleY)
    const sw = Math.max(1, Math.round((ix1 - ix0) * scaleX))
    const sh = Math.max(1, Math.round((iy1 - iy0) * scaleY))

    const out = document.createElement('canvas')
    out.width = sw
    out.height = sh
    const ctx = out.getContext('2d')
    if (!ctx) return
    ctx.drawImage(targetCanvas, sx, sy, sw, sh, 0, 0, sw, sh)

    out.toBlob((blob) => {
      if (!blob) return
      if (capturedUrl) URL.revokeObjectURL(capturedUrl)
      blobRef.current = blob
      setCapturedUrl(URL.createObjectURL(blob))
    }, 'image/png')
  }

  const handleCopyPng = async () => {
    const blob = blobRef.current
    if (!blob) return
    try {
      const ClipboardItemCtor = (
        window as unknown as {
          ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem
        }
      ).ClipboardItem
      if (ClipboardItemCtor && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItemCtor({ 'image/png': blob }),
        ])
        setCopied(true)
        window.setTimeout(() => onDone(), 700)
      }
    } catch {
      // Fallback: download PNG if browser blocks clipboard image write
      handleDownloadPng()
    }
  }

  const handleDownloadPng = () => {
    if (!capturedUrl) return
    const a = document.createElement('a')
    a.href = capturedUrl
    a.download = `${bookTitle.replace(/\.pdf$/i, '')}_p${pageNum}.png`
    document.body.appendChild(a)
    a.click()
    a.remove()
    onDone()
  }

  return (
    <div
      className="absolute inset-0 z-40 cursor-crosshair select-none bg-black/20"
      onMouseDown={(e) => {
        if (e.button !== 0) return
        const rect = e.currentTarget.getBoundingClientRect()
        const x = e.clientX - rect.left
        const y = e.clientY - rect.top
        startRef.current = { x, y }
        setCapturedUrl(null)
        setCopied(false)
        setBox({ x, y, w: 0, h: 0 })
        setDragging(true)
      }}
      onMouseMove={(e) => {
        if (!dragging || !startRef.current) return
        const rect = e.currentTarget.getBoundingClientRect()
        const cx = Math.max(0, Math.min(e.clientX - rect.left, rect.width))
        const cy = Math.max(0, Math.min(e.clientY - rect.top, rect.height))
        const sx = startRef.current.x
        const sy = startRef.current.y
        setBox({
          x: Math.min(sx, cx),
          y: Math.min(sy, cy),
          w: Math.abs(cx - sx),
          h: Math.abs(cy - sy),
        })
      }}
      onMouseUp={() => {
        if (!dragging) return
        setDragging(false)
        if (box && box.w >= 8 && box.h >= 8) {
          void captureRegion(box)
        } else {
          setBox(null)
        }
      }}
    >
      {/* Top Hint Banner */}
      <div className="bg-surface/95 border-outline-variant/70 shadow-2 absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs backdrop-blur-md">
        <span className="text-on-surface font-medium">{t('snip_hint')}</span>
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onDone}
          className="text-outline hover:text-on-surface rounded-full p-0.5"
        >
          <MdClose size={15} />
        </button>
      </div>

      {/* Drawn Selection Rectangle */}
      {box && box.w > 2 && box.h > 2 && (
        <div
          className="border-primary bg-primary/10 pointer-events-none absolute rounded border-2 border-dashed shadow-sm"
          style={{
            left: box.x,
            top: box.y,
            width: box.w,
            height: box.h,
          }}
        />
      )}

      {/* Action Bar once captured */}
      {box && capturedUrl && !dragging && (
        <div
          className="bg-surface/95 border-outline-variant/70 shadow-3 absolute flex items-center gap-1.5 rounded-xl border p-1.5 backdrop-blur-md"
          style={{
            left: Math.max(
              12,
              Math.min(box.x, (wrapperRef.current?.clientWidth ?? 400) - 240),
            ),
            top: Math.min(
              box.y + box.h + 8,
              (wrapperRef.current?.clientHeight ?? 400) - 52,
            ),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void handleCopyPng()}
            className={clsx(
              'typescale-label-small inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition-colors',
              copied
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'bg-primary text-on-primary hover:opacity-90',
            )}
          >
            {copied ? <MdCheck size={14} /> : <MdContentCopy size={14} />}
            <span>{copied ? t('snip_copied') : t('snip_copy')}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadPng}
            className="bg-surface-variant text-on-surface-variant hover:text-on-surface typescale-label-small inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium"
          >
            <MdDownload size={14} />
            <span>{t('snip_download')}</span>
          </button>
          <button
            type="button"
            onClick={onDone}
            className="text-outline hover:text-on-surface rounded-lg p-1"
          >
            <MdClose size={15} />
          </button>
        </div>
      )}
    </div>
  )
}
