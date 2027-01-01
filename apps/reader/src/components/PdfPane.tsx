import clsx from 'clsx'
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  MdArrowBack,
  MdArrowForward,
  MdAutoFixHigh,
  MdAutoStories,
  MdChevronLeft,
  MdChevronRight,
  MdCrop,
  MdCropFree,
  MdCropPortrait,
  MdFilterBAndW,
  MdGridView,
  MdMenuBook,
  MdPanTool,
  MdRotateRight,
  MdSearch,
  MdUndo,
  MdViewStream,
  MdZoomIn,
  MdZoomOut,
} from 'react-icons/md'
import { useSnapshot } from 'valtio'

import {
  useColorScheme,
  useEink,
  useMobile,
  useSync,
  useTranslation,
} from '../hooks'
import { PdfTab } from '../models'
import {
  NormalizedCropBox,
  prewarmFlowWasm,
  wasmApplyScanEnhance,
  wasmDetectContentCrop,
} from '../utils/flowWasm'
import { attachPdfTextLayerSelection } from '../utils/pdfSelection'

import { AIAssistant, PendingChatPrompt } from './AIAssistant'
import { IconButton } from './Button'
import { PdfAnnotations } from './PdfAnnotations'
import {
  PdfLinkLayer,
  PdfPageBrowser,
  PdfQuickFind,
  PdfScanEnhancePopover,
  PdfSnipOverlay,
  PdfTextHighlights,
  computeTextLayerHighlights,
} from './PdfExtras'
import { PdfTextSelectionMenu } from './PdfTextSelectionMenu'

/**
 * Official PDF.js v6 TextLayer stylesheet + horizontal page-flip glide keyframes.
 */
const textLayerStyle = `
@keyframes pdfFlipFromRight {
  from {
    opacity: 0.45;
    transform: translate3d(24px, 0, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

@keyframes pdfFlipFromLeft {
  from {
    opacity: 0.45;
    transform: translate3d(-24px, 0, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

.pdf-flip-next {
  animation: pdfFlipFromRight 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.pdf-flip-prev {
  animation: pdfFlipFromLeft 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.pdf-page-container {
  --user-unit: 1;
  --total-scale-factor: calc(var(--scale-factor, 1) * var(--user-unit));
  --scale-round-x: 1px;
  --scale-round-y: 1px;
  direction: ltr;
}

.pdf-page-container canvas {
  user-select: none;
  -webkit-user-select: none;
}

.textLayer {
  position: absolute;
  text-align: initial;
  inset: 0;
  overflow: clip;
  opacity: 1;
  line-height: 1;
  letter-spacing: normal;
  word-spacing: normal;
  -webkit-text-size-adjust: none;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  caret-color: transparent;
  z-index: 2;
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}

.textLayer span,
.textLayer br {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
  -webkit-user-select: text;
  user-select: text;
}

.textLayer > :not(.markedContent):not(.endOfContent),
.textLayer .markedContent span:not(.markedContent) {
  z-index: 1;
  --font-height: 0;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1;
  --rotate: 0deg;
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}

.textLayer .markedContent {
  display: contents;
}

.textLayer span[role="img"] {
  -webkit-user-select: none;
  user-select: none;
  cursor: default;
}

.textLayer ::selection {
  background: rgba(59, 130, 246, 0.32);
  color: transparent;
}

.dark .textLayer ::selection {
  background: rgba(96, 165, 250, 0.38);
  color: transparent;
}

.textLayer br::selection,
.textLayer .endOfContent::selection {
  background: transparent;
}

.textLayer .endOfContent {
  display: block;
  position: absolute;
  inset: 100% 0 0;
  z-index: 0 !important;
  cursor: default;
  -webkit-user-select: none;
  user-select: none;
}

.textLayer.selecting .endOfContent {
  inset: 0;
  top: 0;
}

/* Prevent footnote/URL link overlays from hijacking drag-selection */
.textLayer.selecting ~ .pdf-link-layer * {
  pointer-events: none !important;
}
`

// --- OffscreenCanvas + GPU ImageBitmap LRU Cache + WASM Auto Crop Box ---

interface OffscreenCanvasLike {
  width: number
  height: number
  getContext(
    contextId: '2d',
    options?: CanvasRenderingContext2DSettings,
  ): CanvasRenderingContext2D | null
}

type OffscreenCanvasCtor = new (
  width: number,
  height: number,
) => OffscreenCanvasLike

interface CachedBitmapPage {
  bitmap: ImageBitmap | HTMLCanvasElement | OffscreenCanvasLike
  isBitmap: boolean
  displayWidth: number
  displayHeight: number
  canvasWidth: number
  canvasHeight: number
  cropBox: NormalizedCropBox | null
}

interface PdfBitmapStore {
  cache: Map<string, CachedBitmapPage>
  inflight: Map<string, Promise<CachedBitmapPage | null>>
}

const MAX_BITMAP_CACHE = 16
const MAX_PDF_DPR = 1.75
const pdfBitmapStores = new WeakMap<object, PdfBitmapStore>()

let cachedTextLayerCtor:
  | (new (params: any) => { render(): Promise<void> })
  | null = null

async function getTextLayerCtor() {
  if (cachedTextLayerCtor) return cachedTextLayerCtor
  const mod = await import('pdfjs-dist')
  cachedTextLayerCtor = mod.TextLayer as any
  return cachedTextLayerCtor!
}

function getToneCssFilter(tone: 'light' | 'dark' | 'eink'): string | undefined {
  if (tone === 'dark') {
    // Hardware GPU tone inversion (0ms CPU readback stall, preserves diagram hues)
    return 'invert(0.9) hue-rotate(180deg) contrast(0.94) brightness(0.96)'
  }
  if (tone === 'eink') {
    // Hardware GPU Carta matte e-paper tone mapping (#1c1b19 ink -> #f1eee8 paper)
    return 'grayscale(100%) contrast(1.14) brightness(0.97) sepia(0.08)'
  }
  return undefined
}

function getBitmapStore(pdf: object): PdfBitmapStore {
  let store = pdfBitmapStores.get(pdf)
  if (!store) {
    store = { cache: new Map(), inflight: new Map() }
    pdfBitmapStores.set(pdf, store)
  }
  return store
}

function bitmapCacheKey(
  pageNum: number,
  scale: number,
  dpr: number,
  rotation: number,
  detectCrop: boolean,
  scanGamma: number,
  scanWhiteClip: number,
): string {
  return `${pageNum}@${Math.round(scale * 1000)}@${Math.round(
    dpr * 100,
  )}@r${rotation}@c${detectCrop ? 1 : 0}@g${Math.round(
    scanGamma * 100,
  )}@w${scanWhiteClip}`
}

function touchCache(
  store: PdfBitmapStore,
  key: string,
): CachedBitmapPage | undefined {
  const entry = store.cache.get(key)
  if (!entry) return undefined
  store.cache.delete(key)
  store.cache.set(key, entry)
  return entry
}

function putCache(
  store: PdfBitmapStore,
  key: string,
  entry: CachedBitmapPage,
): void {
  const existing = store.cache.get(key)
  if (existing && existing.isBitmap) {
    ;(existing.bitmap as ImageBitmap).close()
  }
  store.cache.delete(key)
  store.cache.set(key, entry)

  while (store.cache.size > MAX_BITMAP_CACHE) {
    const oldestKey = store.cache.keys().next().value as string | undefined
    if (!oldestKey) break
    const oldest = store.cache.get(oldestKey)
    if (oldest?.isBitmap) {
      ;(oldest.bitmap as ImageBitmap).close()
    }
    store.cache.delete(oldestKey)
  }
}

async function renderPageToBitmap(
  pdf: any,
  pageNum: number,
  scale: number,
  dpr: number,
  rotation: number,
  detectCrop: boolean,
  scanGamma = 1.0,
  scanWhiteClip = 0,
): Promise<CachedBitmapPage | null> {
  const store = getBitmapStore(pdf)
  const key = bitmapCacheKey(
    pageNum,
    scale,
    dpr,
    rotation,
    detectCrop,
    scanGamma,
    scanWhiteClip,
  )
  const hit = touchCache(store, key)
  if (hit) return hit

  const existing = store.inflight.get(key)
  if (existing) return existing

  const promise = (async (): Promise<CachedBitmapPage | null> => {
    try {
      const page = await pdf.getPage(pageNum)
      const displayVp = page.getViewport({ scale, rotation })
      const canvasVp = page.getViewport({ scale: scale * dpr, rotation })
      const width = Math.max(1, Math.floor(canvasVp.width))
      const height = Math.max(1, Math.floor(canvasVp.height))

      let surface: OffscreenCanvasLike | HTMLCanvasElement
      let ctx: CanvasRenderingContext2D | null
      const OffscreenCtor = (
        globalThis as unknown as { OffscreenCanvas?: OffscreenCanvasCtor }
      ).OffscreenCanvas
      if (OffscreenCtor) {
        surface = new OffscreenCtor(width, height)
        ctx = surface.getContext('2d')
      } else {
        const el = document.createElement('canvas')
        el.width = width
        el.height = height
        surface = el
        ctx = el.getContext('2d')
      }
      if (!ctx) return null

      const task = page.render({
        canvas: surface,
        context: ctx,
        viewport: canvasVp,
      } as any)
      await task.promise

      // Optional KOReader-style WASM binary scan enhancement (ink gamma darkening + dewatermarking)
      if (scanGamma > 1.01 || scanWhiteClip > 0) {
        try {
          const fullImg = ctx.getImageData(0, 0, width, height)
          await wasmApplyScanEnhance(fullImg.data, {
            gamma: scanGamma,
            whiteClip: scanWhiteClip,
          })
          ctx.putImageData(fullImg, 0, 0)
        } catch {
          // Ignore canvas readback errors on tainted pages
        }
      }

      // Run WASM content bbox scan on a tiny 0.25x proxy surface (16x faster, < 2ms!)
      let cropBox: NormalizedCropBox | null = null
      if (detectCrop) {
        try {
          const proxyW = Math.max(32, Math.round(width * 0.25))
          const proxyH = Math.max(32, Math.round(height * 0.25))
          const proxy = OffscreenCtor
            ? new OffscreenCtor(proxyW, proxyH)
            : Object.assign(document.createElement('canvas'), {
                width: proxyW,
                height: proxyH,
              })
          const proxyCtx = proxy.getContext('2d', { willReadFrequently: true })
          if (proxyCtx) {
            proxyCtx.drawImage(
              surface as CanvasImageSource,
              0,
              0,
              proxyW,
              proxyH,
            )
            const imageData = proxyCtx.getImageData(0, 0, proxyW, proxyH)
            cropBox = await wasmDetectContentCrop(
              imageData.data,
              proxyW,
              proxyH,
            )
          }
        } catch {
          cropBox = null
        }
      }

      let bitmap: ImageBitmap | HTMLCanvasElement | OffscreenCanvasLike =
        surface
      let isBitmap = false
      if (typeof createImageBitmap === 'function') {
        try {
          bitmap = await createImageBitmap(surface as CanvasImageSource)
          isBitmap = true
        } catch {
          // Keep surface
        }
      }

      const entry: CachedBitmapPage = {
        bitmap,
        isBitmap,
        displayWidth: displayVp.width,
        displayHeight: displayVp.height,
        canvasWidth: width,
        canvasHeight: height,
        cropBox,
      }
      putCache(store, key, entry)
      return entry
    } catch (err: any) {
      if (err?.name === 'RenderingCancelledException') return null
      return null
    } finally {
      store.inflight.delete(key)
    }
  })()

  store.inflight.set(key, promise)
  return promise
}

interface PdfPaneProps {
  tab: PdfTab
  onMouseDown: () => void
}

export function PdfPane({ tab, onMouseDown }: PdfPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const { rendered, currentPage, totalPages, viewMode } = useSnapshot(tab)
  const { dark: darkScheme } = useColorScheme()
  const { eink, toggleEink } = useEink()
  const mobile = useMobile()
  const tReader = useTranslation('reader')
  const dark = Boolean(darkScheme) && !eink
  const tone: 'light' | 'dark' | 'eink' = eink
    ? 'eink'
    : dark
    ? 'dark'
    : 'light'

  const [showFind, setShowFind] = useState(false)
  const [showPageBrowser, setShowPageBrowser] = useState(false)
  const [showScanEnhance, setShowScanEnhance] = useState(false)
  const [snipMode, setSnipMode] = useState(false)
  const [handMode, setHandMode] = useState(false)
  const [spacePanning, setSpacePanning] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const panStartRef = useRef<{
    x: number
    y: number
    scrollLeft: number
    scrollTop: number
  } | null>(null)

  const [pendingChatPrompt, setPendingChatPrompt] =
    useState<PendingChatPrompt | null>(null)

  const handleAskBook = useCallback((quote: string) => {
    setPendingChatPrompt({ id: Date.now(), text: quote })
  }, [])
  const handleConsumeChatPrompt = useCallback(() => {
    setPendingChatPrompt(null)
  }, [])

  const panActive = handMode || spacePanning

  useEffect(() => {
    prewarmFlowWasm()
    if (containerRef.current) tab.render(containerRef.current)
  }, [tab])

  useEffect(() => {
    if (wrapperRef.current) tab.setContainer(wrapperRef.current)
  }, [tab])

  useSync(tab)

  // Track BOTH container width & height so Fit Page fits cleanly like ePub
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let rafId = 0
    const syncSize = (width: number, height: number) => {
      if (!width || !height) return
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = 0
        tab.setContainerSize(width, height)
      })
    }
    const rect = el.getBoundingClientRect()
    syncSize(rect.width, rect.height)

    const observer = new ResizeObserver(([e]) => {
      if (!e) return
      syncSize(e.contentRect.width, e.contentRect.height)
    })
    observer.observe(el)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [tab])

  // Keyboard shortcuts:
  // - Ctrl/Cmd + F -> Quick Find bar
  // - Ctrl/Cmd + (+ / - / 0) -> Zoom in/out/reset
  // - Alt + Left/Right -> Jump history back/forward (Sioyek/Zotero style!)
  // - Hold Space -> temporary Hand Pan tool when zoomed
  useEffect(() => {
    const isInputTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null
      return Boolean(
        el &&
          (el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.isContentEditable),
      )
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputTarget(e.target)) return

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setShowFind(true)
        return
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault()
          tab.zoomIn()
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault()
          tab.zoomOut()
        } else if (e.key === '0') {
          e.preventDefault()
          tab.setFitMode('page')
        }
        return
      }
      if (e.key === 'Escape') {
        if (showPageBrowser) setShowPageBrowser(false)
        if (showScanEnhance) setShowScanEnhance(false)
        if (handMode) {
          setHandMode(false)
          setIsPanning(false)
          panStartRef.current = null
        }
        if (snipMode) {
          setSnipMode(false)
        }
        return
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'g'
      ) {
        e.preventDefault()
        setShowPageBrowser((v) => !v)
        return
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        tab.goBack()
        return
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault()
        tab.goForward()
        return
      }
      // Hold Space to pan when page overflows viewport
      if (e.code === 'Space' && !e.repeat) {
        const c = containerRef.current
        if (
          c &&
          (c.scrollWidth > c.clientWidth + 4 ||
            c.scrollHeight > c.clientHeight + 4)
        ) {
          e.preventDefault()
          e.stopPropagation()
          setSpacePanning(true)
        }
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePanning(false)
        setIsPanning(false)
        panStartRef.current = null
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [tab, handMode, snipMode, showPageBrowser, showScanEnhance])

  // Wheel & Trackpad gestures
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let lastTurnTs = 0
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const clamped = Math.max(-100, Math.min(100, e.deltaY))
        const factor = Math.exp(-clamped * 0.0025)
        tab.zoomBy(factor)
        return
      }

      if (tab.viewMode !== 'paged') return

      const absX = Math.abs(e.deltaX)
      const absY = Math.abs(e.deltaY)
      const canScrollH = container.scrollWidth > container.clientWidth + 2
      const canScrollV = container.scrollHeight > container.clientHeight + 2

      if (absX > absY && absX >= 10 && !canScrollH) {
        e.preventDefault()
        const now = performance.now()
        if (now - lastTurnTs < 240) return
        lastTurnTs = now
        if (e.deltaX > 0) tab.next()
        else tab.prev()
        return
      }

      if (absY >= 4) {
        if (!canScrollV) {
          e.preventDefault()
          const now = performance.now()
          if (now - lastTurnTs < 200) return
          lastTurnTs = now
          if (e.deltaY > 0) tab.next()
          else tab.prev()
        } else {
          const atTop = container.scrollTop <= 1
          const atBottom =
            container.scrollTop + container.clientHeight >=
            container.scrollHeight - 2
          if ((e.deltaY > 0 && atBottom) || (e.deltaY < 0 && atTop)) {
            e.preventDefault()
            const now = performance.now()
            if (now - lastTurnTs < 280) return
            lastTurnTs = now
            if (e.deltaY > 0) tab.next()
            else tab.prev()
          }
        }
      }
    }

    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => container.removeEventListener('wheel', handleWheel)
  }, [tab])

  // Touch gestures: 1-finger horizontal swipe flips pages, 2-finger pinch zooms
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let startX = 0
    let startY = 0
    let pinchStartDist = 0
    let pinchStartScale = 1

    const touchDist = (t: TouchList) => {
      const dx = t[0]!.clientX - t[1]!.clientX
      const dy = t[0]!.clientY - t[1]!.clientY
      return Math.hypot(dx, dy)
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinchStartDist = touchDist(e.touches)
        pinchStartScale = tab.scale
      } else if (e.touches.length === 1) {
        startX = e.touches[0]!.clientX
        startY = e.touches[0]!.clientY
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDist > 10) {
        e.preventDefault()
        const ratio = touchDist(e.touches) / pinchStartDist
        tab.setScale(pinchStartScale * ratio)
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      if (pinchStartDist > 0 && e.touches.length < 2) {
        pinchStartDist = 0
        return
      }
      if (tab.viewMode !== 'paged' || e.changedTouches.length !== 1) return
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed) return

      const dx = e.changedTouches[0]!.clientX - startX
      const dy = e.changedTouches[0]!.clientY - startY
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) tab.next()
        else tab.prev()
      }
    }

    container.addEventListener('touchstart', onTouchStart, { passive: true })
    container.addEventListener('touchmove', onTouchMove, { passive: false })
    container.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      container.removeEventListener('touchstart', onTouchStart)
      container.removeEventListener('touchmove', onTouchMove)
      container.removeEventListener('touchend', onTouchEnd)
    }
  }, [tab])

  // Reset scroll when flipping pages in paged mode
  useEffect(() => {
    if (viewMode === 'paged' && containerRef.current) {
      containerRef.current.scrollTop = 0
      containerRef.current.scrollLeft = 0
    }
  }, [currentPage, viewMode])

  return (
    <div className="flex h-full flex-col" onMouseDown={onMouseDown}>
      <style>{textLayerStyle}</style>
      <PdfPaneHeader
        tab={tab}
        eink={eink}
        showFind={showFind}
        showPageBrowser={showPageBrowser}
        showScanEnhance={showScanEnhance}
        snipMode={snipMode}
        handMode={handMode}
        onToggleEink={toggleEink}
        onToggleFind={() => setShowFind((v) => !v)}
        onTogglePageBrowser={() => setShowPageBrowser((v) => !v)}
        onToggleScanEnhance={() => setShowScanEnhance((v) => !v)}
        onToggleSnip={() => {
          setSnipMode((v) => !v)
          setHandMode(false)
        }}
        onToggleHand={() => {
          setHandMode((v) => !v)
          setSnipMode(false)
        }}
      />
      <div
        ref={wrapperRef}
        className="group/pdf relative flex-1 overflow-hidden"
      >
        <div
          ref={containerRef}
          className={clsx(
            'scroll absolute inset-0 select-none',
            panActive ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : '',
            tone === 'dark' ? 'bg-neutral-900' : 'bg-surface2',
          )}
          onMouseDown={(e) => {
            if (!panActive || e.button !== 0 || !containerRef.current) return
            e.preventDefault()
            panStartRef.current = {
              x: e.clientX,
              y: e.clientY,
              scrollLeft: containerRef.current.scrollLeft,
              scrollTop: containerRef.current.scrollTop,
            }
            setIsPanning(true)
          }}
          onMouseMove={(e) => {
            if (!isPanning || !panStartRef.current || !containerRef.current)
              return
            const dx = e.clientX - panStartRef.current.x
            const dy = e.clientY - panStartRef.current.y
            containerRef.current.scrollLeft =
              panStartRef.current.scrollLeft - dx
            containerRef.current.scrollTop = panStartRef.current.scrollTop - dy
          }}
          onMouseUp={() => {
            if (isPanning) {
              setIsPanning(false)
              panStartRef.current = null
            }
          }}
          onMouseLeave={() => {
            if (isPanning) {
              setIsPanning(false)
              panStartRef.current = null
            }
          }}
        >
          {rendered && (
            <PdfRenderer
              tab={tab}
              tone={tone}
              scrollContainerRef={containerRef}
              onAskBook={handleAskBook}
            />
          )}
        </div>

        {/* Left / Right hover page-flip buttons (identical to ePub) */}
        {mobile === false && viewMode === 'paged' && totalPages > 1 && (
          <>
            <button
              type="button"
              title={tReader('prev_page')}
              aria-label={tReader('prev_page')}
              disabled={currentPage <= 1}
              onClick={() => tab.prev()}
              className="bg-surface/90 text-on-surface-variant hover:bg-surface hover:text-on-surface border-outline-variant/50 shadow-1 absolute left-3 top-1/2 z-10 flex h-11 w-9 -translate-y-1/2 items-center justify-center rounded-full border opacity-0 backdrop-blur-sm transition-all duration-200 hover:!opacity-100 disabled:pointer-events-none disabled:!opacity-0 group-hover/pdf:opacity-50"
            >
              <MdChevronLeft size={24} />
            </button>
            <button
              type="button"
              title={tReader('next_page')}
              aria-label={tReader('next_page')}
              disabled={currentPage >= totalPages}
              onClick={() => tab.next()}
              className="bg-surface/90 text-on-surface-variant hover:bg-surface hover:text-on-surface border-outline-variant/50 shadow-1 absolute right-3 top-1/2 z-10 flex h-11 w-9 -translate-y-1/2 items-center justify-center rounded-full border opacity-0 backdrop-blur-sm transition-all duration-200 hover:!opacity-100 disabled:pointer-events-none disabled:!opacity-0 group-hover/pdf:opacity-50"
            >
              <MdChevronRight size={24} />
            </button>
          </>
        )}

        {/* Floating escape pill when Hand Pan tool is active */}
        {handMode && (
          <button
            type="button"
            onClick={() => {
              setHandMode(false)
              setIsPanning(false)
              panStartRef.current = null
            }}
            className="bg-primary text-on-primary shadow-2 absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-95"
          >
            <MdPanTool size={14} />
            <span>{tReader('hand_pan_banner')}</span>
          </button>
        )}

        {/* Ctrl+F In-Pane Quick Find Bar */}
        {showFind && (
          <PdfQuickFind tab={tab} onClose={() => setShowFind(false)} />
        )}

        {/* KOReader-style WASM Scan Enhancement Popover */}
        {showScanEnhance && (
          <PdfScanEnhancePopover
            tab={tab}
            onClose={() => setShowScanEnhance(false)}
          />
        )}

        {/* KOReader-style Visual Page Browser Thumbnail Grid */}
        {showPageBrowser && (
          <PdfPageBrowser tab={tab} onClose={() => setShowPageBrowser(false)} />
        )}

        {/* Zotero/Readwise Region Capture / Snip Overlay */}
        {snipMode && (
          <PdfSnipOverlay
            wrapperRef={wrapperRef}
            scrollContainerRef={containerRef}
            bookTitle={tab.book.name}
            pageNum={currentPage}
            onDone={() => setSnipMode(false)}
          />
        )}

        {!panActive && !snipMode && (
          <PdfTextSelectionMenu
            tab={tab}
            scrollContainerRef={containerRef}
            wrapperRef={wrapperRef}
            onAskBook={handleAskBook}
          />
        )}
        <AIAssistant
          tab={tab}
          pendingChatPrompt={pendingChatPrompt}
          onConsumeChatPrompt={handleConsumeChatPrompt}
        />
      </div>
      <PdfPaneFooter tab={tab} />
    </div>
  )
}

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

interface PdfPaneHeaderProps {
  tab: PdfTab
  eink: boolean
  showFind: boolean
  showPageBrowser: boolean
  showScanEnhance: boolean
  snipMode: boolean
  handMode: boolean
  onToggleEink: () => void
  onToggleFind: () => void
  onTogglePageBrowser: () => void
  onToggleScanEnhance: () => void
  onToggleSnip: () => void
  onToggleHand: () => void
}

function PdfPaneHeader({
  tab,
  eink,
  showFind,
  showPageBrowser,
  showScanEnhance,
  snipMode,
  handMode,
  onToggleEink,
  onToggleFind,
  onTogglePageBrowser,
  onToggleScanEnhance,
  onToggleSnip,
  onToggleHand,
}: PdfPaneHeaderProps) {
  const {
    currentPage,
    totalPages,
    scale,
    fitMode,
    spread,
    viewMode,
    cropMargins,
    scanGamma,
    scanWhiteClip,
    jumpBackStack,
    jumpForwardStack,
  } = useSnapshot(tab)
  const scanEnhanceActive = scanGamma > 1.01 || scanWhiteClip > 0
  const [pageDraft, setPageDraft] = useState(String(currentPage))
  const t = useTranslation('reader')

  useEffect(() => {
    setPageDraft(String(currentPage))
  }, [currentPage])

  const commitPage = () => {
    const parsed = parseInt(pageDraft, 10)
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= totalPages) {
      tab.display(`page:${parsed}`, true)
    } else {
      setPageDraft(String(currentPage))
    }
  }

  const selectValue =
    fitMode === 'page'
      ? 'fit-page'
      : fitMode === 'width'
      ? 'fit-width'
      : 'custom'

  return (
    <div className="bg-surface1 text-on-surface border-outline-variant/40 flex h-10 shrink-0 items-center justify-between gap-2 border-b px-2.5 text-sm">
      {/* Left: Jump history + Page navigation */}
      <div className="flex items-center gap-0.5">
        {(jumpBackStack.length > 0 || jumpForwardStack.length > 0) && (
          <div className="mr-1 flex items-center">
            <IconButton
              title={t('jump_back')}
              Icon={MdArrowBack}
              size={16}
              disabled={jumpBackStack.length === 0}
              onClick={() => tab.goBack()}
            />
            <IconButton
              title={t('jump_forward')}
              Icon={MdArrowForward}
              size={16}
              disabled={jumpForwardStack.length === 0}
              onClick={() => tab.goForward()}
            />
          </div>
        )}
        <IconButton
          title={t('prev_page')}
          Icon={MdChevronLeft}
          size={20}
          disabled={currentPage <= 1}
          onClick={() => tab.prev()}
        />
        <div
          className="bg-surface ring-outline-variant/70 focus-within:ring-primary flex items-center gap-1 rounded-md px-1.5 py-0.5 ring-1"
          title={t('page_input_hint')}
        >
          <input
            type="text"
            inputMode="numeric"
            value={pageDraft}
            onChange={(e) =>
              setPageDraft(e.target.value.replace(/[^0-9]/g, ''))
            }
            onBlur={commitPage}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitPage()
                ;(e.target as HTMLInputElement).blur()
              } else if (e.key === 'Escape') {
                setPageDraft(String(currentPage))
                ;(e.target as HTMLInputElement).blur()
              }
            }}
            className="text-on-surface w-9 bg-transparent text-center font-mono text-xs tabular-nums outline-none"
          />
          <span className="text-outline font-mono text-xs tabular-nums">
            / {totalPages}
          </span>
        </div>
        <IconButton
          title={t('next_page')}
          Icon={MdChevronRight}
          size={20}
          disabled={currentPage >= totalPages}
          onClick={() => tab.next()}
        />
      </div>

      {/* Center: Zoom + Tools */}
      <div className="flex items-center gap-1">
        <div className="bg-surface-variant/60 flex items-center gap-0.5 rounded-lg p-0.5">
          <IconButton
            title="Zoom out (Ctrl -)"
            Icon={MdZoomOut}
            size={17}
            onClick={() => tab.zoomOut()}
          />
          <select
            value={selectValue}
            onChange={(e) => {
              const v = e.target.value
              if (v === 'fit-page') tab.setFitMode('page')
              else if (v === 'fit-width') tab.setFitMode('width')
              else {
                const num = parseFloat(v)
                if (!Number.isNaN(num)) tab.setScale(num)
              }
            }}
            className="text-on-surface bg-transparent px-1 text-center font-mono text-xs tabular-nums outline-none ring-0 focus-visible:ring-0"
          >
            {fitMode === 'custom' && (
              <option value="custom">{Math.round(scale * 100)}%</option>
            )}
            <option value="fit-page">
              {t('fit_page')} ({Math.round(scale * 100)}%)
            </option>
            <option value="fit-width">{t('fit_width')}</option>
            {ZOOM_PRESETS.map((z) => (
              <option key={z} value={String(z)}>
                {Math.round(z * 100)}%
              </option>
            ))}
          </select>
          <IconButton
            title="Zoom in (Ctrl +)"
            Icon={MdZoomIn}
            size={17}
            onClick={() => tab.zoomIn()}
          />
        </div>

        {/* Layout & Pro PDF Tools */}
        <div className="bg-surface-variant/60 flex items-center gap-0.5 rounded-lg p-0.5">
          {viewMode === 'paged' && (
            <IconButton
              title={spread === 'double' ? t('double_page') : t('single_page')}
              Icon={spread === 'double' ? MdMenuBook : MdCropPortrait}
              size={17}
              className={
                spread === 'double'
                  ? 'bg-primary-container text-on-primary-container'
                  : 'text-on-surface-variant'
              }
              onClick={() =>
                tab.setSpread(spread === 'double' ? 'single' : 'double')
              }
            />
          )}
          <IconButton
            title={
              viewMode === 'paged' ? t('scroll_single') : t('scroll_continuous')
            }
            Icon={viewMode === 'paged' ? MdAutoStories : MdViewStream}
            size={17}
            className="text-on-surface-variant"
            onClick={() =>
              tab.setViewMode(viewMode === 'paged' ? 'scroll' : 'paged')
            }
          />
          <IconButton
            title={t('crop_margins')}
            Icon={MdCrop}
            size={17}
            className={
              cropMargins
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-variant'
            }
            onClick={() => tab.toggleCropMargins()}
          />
          <IconButton
            title={t('scan_enhance')}
            Icon={MdAutoFixHigh}
            size={17}
            className={
              showScanEnhance || scanEnhanceActive
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-variant'
            }
            onClick={onToggleScanEnhance}
          />
          <IconButton
            title={t('page_browser')}
            Icon={MdGridView}
            size={17}
            className={
              showPageBrowser
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-variant'
            }
            onClick={onTogglePageBrowser}
          />
          <IconButton
            title={t('rotate')}
            Icon={MdRotateRight}
            size={17}
            className="text-on-surface-variant"
            onClick={() => tab.rotateCW()}
          />
          <IconButton
            title={t('snip_area')}
            Icon={MdCropFree}
            size={17}
            className={
              snipMode
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-variant'
            }
            onClick={onToggleSnip}
          />
          <IconButton
            title={t('hand_pan')}
            Icon={MdPanTool}
            size={16}
            className={
              handMode
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-variant'
            }
            onClick={onToggleHand}
          />
          <IconButton
            title={t('eink_mode')}
            Icon={MdFilterBAndW}
            size={17}
            className={
              eink ? 'bg-primary text-on-primary' : 'text-on-surface-variant'
            }
            onClick={onToggleEink}
          />
          <IconButton
            title={t('quick_find')}
            Icon={MdSearch}
            size={17}
            className={
              showFind
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-variant'
            }
            onClick={onToggleFind}
          />
        </div>
      </div>

      <div
        className="text-outline hidden max-w-[20%] truncate text-xs lg:block"
        title={tab.book.name}
      >
        {tab.book.name.replace(/\.pdf$/i, '')}
      </div>
    </div>
  )
}

function PdfPaneFooter({ tab }: { tab: PdfTab }) {
  const { book, currentPage, totalPages, locationToReturn } = useSnapshot(tab)
  const [hoverPage, setHoverPage] = useState<number | null>(null)
  const [hoverX, setHoverX] = useState(0)
  const t = useTranslation('reader')

  const navPath = tab.getNavPath()
  const percent =
    totalPages > 0
      ? Math.max(0, Math.min(100, (currentPage / totalPages) * 100))
      : Math.max(0, Math.min(100, (book.percentage ?? 0) * 100))

  return (
    <div className="bg-surface1 text-outline border-outline-variant/40 relative shrink-0 border-t">
      {/* Interactive Scrubber Progress Bar */}
      <div
        role="slider"
        aria-label="Reading progress"
        aria-valuemin={1}
        aria-valuemax={totalPages || 1}
        aria-valuenow={currentPage}
        tabIndex={0}
        className="group/scrub relative h-2 w-full cursor-pointer"
        onMouseMove={(e) => {
          if (!totalPages) return
          const rect = e.currentTarget.getBoundingClientRect()
          const ratio = Math.max(
            0,
            Math.min(1, (e.clientX - rect.left) / rect.width),
          )
          setHoverPage(
            Math.max(
              1,
              Math.min(totalPages, Math.round(ratio * (totalPages - 1)) + 1),
            ),
          )
          setHoverX(e.clientX - rect.left)
        }}
        onMouseLeave={() => setHoverPage(null)}
        onClick={(e) => {
          if (!totalPages) return
          const rect = e.currentTarget.getBoundingClientRect()
          const ratio = Math.max(
            0,
            Math.min(1, (e.clientX - rect.left) / rect.width),
          )
          const target = Math.max(
            1,
            Math.min(totalPages, Math.round(ratio * (totalPages - 1)) + 1),
          )
          tab.display(`page:${target}`, true)
        }}
      >
        <div className="bg-surface-variant/70 absolute inset-x-0 top-0 h-[3px] transition-all group-hover/scrub:h-[5px]">
          <div
            className="bg-primary/80 h-full transition-all duration-200"
            style={{ width: `${percent}%` }}
          />
        </div>
        {hoverPage !== null && (
          <div
            className="bg-inverse-surface text-inverse-on-surface shadow-2 pointer-events-none absolute -top-7 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-0.5 font-mono text-[11px]"
            style={{ left: Math.max(36, hoverX) }}
          >
            {t('goto_page').replace('{n}', String(hoverPage))}
          </div>
        )}
      </div>

      {/* Footer Info / Return-to-Previous-Position Bar (exact parity with ePub) */}
      <div className="flex h-6 items-center justify-between gap-3 px-3 text-[11px]">
        {locationToReturn ? (
          <div className="flex w-full items-center justify-between gap-2">
            <button
              type="button"
              className="text-primary hover:bg-primary/10 inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors"
              onClick={() => {
                const target = locationToReturn.start.cfi
                tab.hidePrevLocation()
                tab.display(target, false)
              }}
            >
              <MdUndo size={13} />
              <span>
                {t('return_prev')} ({locationToReturn.start.displayed.page})
              </span>
            </button>
            <button
              type="button"
              className="text-outline hover:text-on-surface rounded-md px-2 py-0.5 transition-colors"
              onClick={() => tab.hidePrevLocation()}
            >
              {t('stay')}
            </button>
          </div>
        ) : (
          <>
            <div className="scroll-h flex min-w-0 items-center gap-1 opacity-80">
              {navPath.length > 0 ? (
                navPath.map((item, i) => (
                  <button
                    key={item.id ?? i}
                    type="button"
                    onClick={() => {
                      if (item.href) tab.display(item.href, true)
                    }}
                    className="hover:text-on-surface flex shrink-0 items-center transition-colors"
                  >
                    <span className="max-w-[180px] truncate">
                      {item.label.trim()}
                    </span>
                    {i !== navPath.length - 1 && (
                      <MdChevronRight size={14} className="mx-0.5 opacity-60" />
                    )}
                  </button>
                ))
              ) : (
                <span className="truncate">
                  {tab.book.name.replace(/\.pdf$/i, '')}
                </span>
              )}
            </div>
            <span className="shrink-0 font-mono tabular-nums">
              {percent.toFixed(0)}%
            </span>
          </>
        )}
      </div>
    </div>
  )
}

interface PdfRendererProps {
  tab: PdfTab
  tone: 'light' | 'dark' | 'eink'
  scrollContainerRef: React.RefObject<HTMLDivElement>
  onAskBook?: (quote: string) => void
}

function PdfRenderer({
  tab,
  tone,
  scrollContainerRef,
  onAskBook,
}: PdfRendererProps) {
  const {
    pdf,
    totalPages,
    currentPage,
    scale,
    fitMode,
    spread,
    viewMode,
    rotation,
    cropMargins,
    scanGamma,
    scanWhiteClip,
    lastFlipDir,
  } = useSnapshot(tab)
  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  })
  const [visibleCenter, setVisibleCenter] = useState(currentPage)
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const scrollDrivenPageRef = useRef<number | null>(null)

  const [renderScale, setRenderScale] = useState(scale)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setRenderScale(scale)
    }, 65)
    return () => window.clearTimeout(timer)
  }, [scale])

  useEffect(() => {
    if (!pdf) return
    let cancelled = false
    pdf
      .getPage(1)
      .then((page: any) => {
        if (cancelled) return
        const vp = page.getViewport({ scale: 1, rotation })
        setBaseSize({ width: vp.width, height: vp.height })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [pdf, rotation])

  useEffect(() => {
    if (fitMode !== 'custom') void tab.applyFit()
  }, [tab, fitMode, spread, viewMode, rotation, totalPages])

  useEffect(() => {
    if (viewMode !== 'scroll' || !totalPages) return
    if (scrollDrivenPageRef.current === currentPage) {
      scrollDrivenPageRef.current = null
      return
    }
    setVisibleCenter(currentPage)
    const slot = pageRefs.current.get(currentPage)
    const container = scrollContainerRef.current
    if (slot && container) {
      container.scrollTo({ top: Math.max(0, slot.offsetTop - 16) })
    }
  }, [currentPage, viewMode, totalPages, scrollContainerRef])

  useEffect(() => {
    if (viewMode !== 'scroll') return
    const container = scrollContainerRef.current
    if (!container || !totalPages) return

    let rafId = 0
    const updateVisiblePage = () => {
      rafId = 0
      const scrollMid = container.scrollTop + container.clientHeight * 0.4
      const approxPageHeight = baseSize.height * scale + 20
      const guess = Math.max(
        1,
        Math.min(totalPages, Math.floor(scrollMid / approxPageHeight) + 1),
      )

      let bestPage = guess
      let bestDist = Infinity
      const lo = Math.max(1, guess - 3)
      const hi = Math.min(totalPages, guess + 3)
      for (let p = lo; p <= hi; p++) {
        const el = pageRefs.current.get(p)
        if (!el) continue
        const mid = el.offsetTop + el.offsetHeight / 2
        const dist = Math.abs(mid - scrollMid)
        if (dist < bestDist) {
          bestDist = dist
          bestPage = p
        }
      }

      setVisibleCenter((prev) => (prev === bestPage ? prev : bestPage))
      if (bestPage !== tab.currentPage) {
        scrollDrivenPageRef.current = bestPage
        tab.goToPage(bestPage)
      }
    }

    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(updateVisiblePage)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      container.removeEventListener('scroll', onScroll)
    }
  }, [viewMode, scrollContainerRef, totalPages, baseSize.height, scale, tab])

  const pageNumbers = useMemo(
    () => Array.from({ length: totalPages }, (_, i) => i + 1),
    [totalPages],
  )

  if (!pdf || totalPages === 0) return null

  const estWidth = Math.round(baseSize.width * scale)
  const estHeight = Math.round(baseSize.height * scale)

  if (viewMode === 'paged') {
    const pagesToShow =
      spread === 'double' && currentPage + 1 <= totalPages
        ? [currentPage, currentPage + 1]
        : [currentPage]

    const flipClass =
      tone === 'eink'
        ? ''
        : lastFlipDir > 0
        ? 'pdf-flip-next'
        : lastFlipDir < 0
        ? 'pdf-flip-prev'
        : ''

    return (
      <div className="flex min-h-full min-w-full p-4">
        <div
          key={`spread-${currentPage}-${spread}-${rotation}`}
          className={clsx('m-auto flex items-center gap-3', flipClass)}
        >
          {pagesToShow.map((p, idx) => (
            <PdfPage
              key={idx}
              tab={tab}
              pageNum={p}
              totalPages={totalPages}
              displayScale={scale}
              renderScale={renderScale}
              tone={tone}
              rotation={rotation}
              cropMargins={cropMargins}
              scanGamma={scanGamma}
              scanWhiteClip={scanWhiteClip}
              defaultWidth={estWidth}
              defaultHeight={estHeight}
              prefetchNeighbors={idx === 0}
              prefetchStep={spread === 'double' ? 2 : 1}
              onAskBook={onAskBook}
            />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-w-full flex-col gap-5 py-5 px-4">
      {pageNumbers.map((pageNum) => {
        const isActive = Math.abs(pageNum - visibleCenter) <= 2
        return (
          <div
            key={pageNum}
            ref={(el) => {
              if (el) pageRefs.current.set(pageNum, el)
              else pageRefs.current.delete(pageNum)
            }}
            style={
              isActive ? undefined : { width: estWidth, height: estHeight }
            }
            className={clsx(
              'mx-auto',
              !isActive &&
                'bg-surface/40 border-outline-variant/30 flex items-center justify-center rounded-sm border shadow-sm',
            )}
          >
            {isActive ? (
              <PdfPage
                tab={tab}
                pageNum={pageNum}
                totalPages={totalPages}
                displayScale={scale}
                renderScale={renderScale}
                tone={tone}
                rotation={rotation}
                cropMargins={cropMargins}
                scanGamma={scanGamma}
                scanWhiteClip={scanWhiteClip}
                defaultWidth={estWidth}
                defaultHeight={estHeight}
                prefetchNeighbors={pageNum === visibleCenter}
                prefetchStep={1}
                onAskBook={onAskBook}
              />
            ) : (
              <span className="text-outline/50 font-mono text-xs">
                {pageNum}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

interface PdfPageProps {
  tab: PdfTab
  pageNum: number
  totalPages: number
  displayScale: number
  renderScale: number
  tone: 'light' | 'dark' | 'eink'
  rotation: number
  cropMargins: boolean
  scanGamma: number
  scanWhiteClip: number
  defaultWidth: number
  defaultHeight: number
  prefetchNeighbors?: boolean
  prefetchStep?: number
  onAskBook?: (quote: string) => void
}

const PdfPage: React.FC<PdfPageProps> = React.memo(function PdfPage({
  tab,
  pageNum,
  totalPages,
  displayScale,
  renderScale,
  tone,
  rotation,
  cropMargins,
  scanGamma,
  scanWhiteClip,
  defaultWidth,
  defaultHeight,
  prefetchNeighbors,
  prefetchStep = 1,
  onAskBook,
}: PdfPageProps) {
  const { keyword } = useSnapshot(tab)
  const definitions = useSnapshot(tab.book).definitions
  const pageElRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const cleanupSelectionRef = useRef<(() => void) | null>(null)
  const genRef = useRef(0)
  const [intrinsicSize, setIntrinsicSize] = useState<{
    width: number
    height: number
  } | null>(null)
  const [cropBox, setCropBox] = useState<NormalizedCropBox | null>(null)
  const [textLayerVersion, setTextLayerVersion] = useState(0)
  const [highlightBoxes, setHighlightBoxes] = useState<
    ReturnType<typeof computeTextLayerHighlights>
  >([])
  const gpuToneFilter = getToneCssFilter(tone)

  // Effective scale boosts nicely when WASM margin crop trims wasted white borders
  const cropRatioW =
    cropMargins && cropBox ? Math.max(0.4, cropBox.right - cropBox.left) : 1
  const cropRatioH =
    cropMargins && cropBox ? Math.max(0.4, cropBox.bottom - cropBox.top) : 1
  const cropBoost =
    cropMargins && cropBox ? Math.min(1 / cropRatioW, 1 / cropRatioH, 1.65) : 1

  const effectiveDisplayScale = displayScale * cropBoost
  const effectiveRenderScale = renderScale * cropBoost

  const fullWidth = intrinsicSize
    ? Math.round(intrinsicSize.width * effectiveDisplayScale)
    : Math.round(defaultWidth * cropBoost)
  const fullHeight = intrinsicSize
    ? Math.round(intrinsicSize.height * effectiveDisplayScale)
    : Math.round(defaultHeight * cropBoost)

  const frameWidth =
    cropMargins && cropBox ? Math.round(fullWidth * cropRatioW) : fullWidth
  const frameHeight =
    cropMargins && cropBox ? Math.round(fullHeight * cropRatioH) : fullHeight
  const shiftX =
    cropMargins && cropBox ? -Math.round(cropBox.left * fullWidth) : 0
  const shiftY =
    cropMargins && cropBox ? -Math.round(cropBox.top * fullHeight) : 0

  const blitEntry = useCallback(
    (entry: CachedBitmapPage, renderedAtScale: number) => {
      const canvas = canvasRef.current
      if (!canvas) return
      if (
        canvas.width !== entry.canvasWidth ||
        canvas.height !== entry.canvasHeight
      ) {
        canvas.width = entry.canvasWidth
        canvas.height = entry.canvasHeight
      }
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(entry.bitmap as CanvasImageSource, 0, 0)
      }
      setCropBox(cropMargins ? entry.cropBox : null)
      if (renderedAtScale > 0) {
        const nextW = entry.displayWidth / renderedAtScale
        const nextH = entry.displayHeight / renderedAtScale
        setIntrinsicSize((prev) =>
          prev &&
          Math.abs(prev.width - nextW) < 0.5 &&
          Math.abs(prev.height - nextH) < 0.5
            ? prev
            : { width: nextW, height: nextH },
        )
      }
    },
    [cropMargins],
  )

  // Synchronously blit cached ImageBitmap before browser paint -> 0-frame flash on flip!
  useLayoutEffect(() => {
    const pdf = tab.pdf
    if (!pdf || !canvasRef.current) return
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PDF_DPR)
    const store = getBitmapStore(pdf)
    const cached = touchCache(
      store,
      bitmapCacheKey(
        pageNum,
        effectiveRenderScale,
        dpr,
        rotation,
        cropMargins,
        scanGamma,
        scanWhiteClip,
      ),
    )
    if (cached) {
      blitEntry(cached, effectiveRenderScale)
    }
  }, [
    tab.pdf,
    pageNum,
    effectiveRenderScale,
    rotation,
    cropMargins,
    scanGamma,
    scanWhiteClip,
    blitEntry,
  ])

  const renderPage = useCallback(async () => {
    const gen = ++genRef.current
    const pdf = tab.pdf
    const canvas = canvasRef.current
    const textLayerContainer = textLayerRef.current
    if (!pdf || !canvas || !textLayerContainer) return

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PDF_DPR)
    const store = getBitmapStore(pdf)
    const key = bitmapCacheKey(
      pageNum,
      effectiveRenderScale,
      dpr,
      rotation,
      cropMargins,
      scanGamma,
      scanWhiteClip,
    )

    const cached = touchCache(store, key)
    const entry =
      cached ??
      (await renderPageToBitmap(
        pdf,
        pageNum,
        effectiveRenderScale,
        dpr,
        rotation,
        cropMargins,
        scanGamma,
        scanWhiteClip,
      ))

    if (gen !== genRef.current || !entry || !canvasRef.current) return
    blitEntry(entry, effectiveRenderScale)

    // Yield 1 animation frame so the crisp page bitmap paints first at 60-120fps,
    // then mount the selectable TextLayer without janking the page flip.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (gen !== genRef.current || !textLayerRef.current) return

    try {
      const page = await pdf.getPage(pageNum)
      if (gen !== genRef.current || !textLayerRef.current) return
      const displayVp = page.getViewport({
        scale: effectiveRenderScale,
        rotation,
      })
      const [textContent, TextLayer] = await Promise.all([
        page.getTextContent(),
        getTextLayerCtor(),
      ])
      if (gen !== genRef.current || !textLayerRef.current) return

      const containerEl = textLayerRef.current
      cleanupSelectionRef.current?.()
      cleanupSelectionRef.current = null
      containerEl.innerHTML = ''
      containerEl.style.setProperty(
        '--scale-factor',
        String(effectiveRenderScale),
      )
      containerEl.style.setProperty(
        '--total-scale-factor',
        String(effectiveRenderScale),
      )

      const textLayer = new TextLayer({
        textContentSource: textContent,
        container: containerEl,
        viewport: displayVp,
      })
      await textLayer.render()
      if (gen === genRef.current && textLayerRef.current === containerEl) {
        cleanupSelectionRef.current = attachPdfTextLayerSelection(containerEl)
        setTextLayerVersion((v) => v + 1)
      }
    } catch {
      // Ignore cancelled or non-text PDF pages
    }
  }, [
    tab.pdf,
    pageNum,
    effectiveRenderScale,
    rotation,
    cropMargins,
    scanGamma,
    scanWhiteClip,
    blitEntry,
  ])

  useEffect(() => {
    void renderPage()
    return () => {
      cleanupSelectionRef.current?.()
      cleanupSelectionRef.current = null
    }
  }, [renderPage])

  // Separate sequential idle prefetch so scroll-center changes NEVER wipe TextLayer mid-selection
  useEffect(() => {
    const pdf = tab.pdf
    if (!pdf || !prefetchNeighbors) return
    let cancelled = false
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PDF_DPR)
    const neighbors = [
      pageNum + prefetchStep,
      pageNum - prefetchStep,
      ...(prefetchStep > 1 ? [pageNum + prefetchStep + 1] : []),
    ].filter(
      (p, idx, arr) => p >= 1 && p <= totalPages && arr.indexOf(p) === idx,
    )

    const waitIdle = () =>
      new Promise<void>((resolve) => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => resolve(), { timeout: 350 })
        } else {
          setTimeout(resolve, 48)
        }
      })

    void (async () => {
      for (const nextPage of neighbors) {
        await waitIdle()
        if (cancelled) return
        await renderPageToBitmap(
          pdf,
          nextPage,
          effectiveRenderScale,
          dpr,
          rotation,
          cropMargins,
          scanGamma,
          scanWhiteClip,
        )
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    tab.pdf,
    pageNum,
    totalPages,
    effectiveRenderScale,
    rotation,
    cropMargins,
    scanGamma,
    scanWhiteClip,
    prefetchNeighbors,
    prefetchStep,
  ])

  // Recompute non-destructive in-page Search & Definition highlight rectangles
  useEffect(() => {
    if (!textLayerRef.current || !pageElRef.current) return
    const boxes = computeTextLayerHighlights(
      textLayerRef.current,
      pageElRef.current,
      keyword,
      definitions ?? [],
    )
    setHighlightBoxes(boxes)
  }, [keyword, definitions, textLayerVersion, fullWidth, fullHeight])

  return (
    <div
      className="shadow-2 relative shrink-0 overflow-hidden"
      style={{
        width: frameWidth,
        height: frameHeight,
        transform: 'translateZ(0)',
      }}
    >
      <div
        ref={pageElRef}
        className="pdf-page-container relative overflow-hidden"
        data-page={pageNum}
        style={
          {
            width: fullWidth,
            height: fullHeight,
            '--scale-factor': effectiveDisplayScale,
            '--total-scale-factor': effectiveDisplayScale,
            transform:
              shiftX !== 0 || shiftY !== 0
                ? `translate3d(${shiftX}px, ${shiftY}px, 0)`
                : undefined,
          } as React.CSSProperties
        }
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full"
          style={{
            filter: gpuToneFilter,
          }}
        />
        <PdfTextHighlights boxes={highlightBoxes} />
        <div ref={textLayerRef} className="textLayer" />
        <PdfLinkLayer
          tab={tab}
          pageNum={pageNum}
          scale={effectiveDisplayScale}
          rotation={rotation}
        />
        <PdfAnnotations
          tab={tab}
          pageNum={pageNum}
          width={fullWidth}
          height={fullHeight}
          onAskBook={onAskBook}
        />
      </div>
    </div>
  )
})
