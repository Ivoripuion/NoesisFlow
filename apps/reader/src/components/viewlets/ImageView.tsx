import { useBoolean } from '@literal-ui/hooks'
import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'

import {
  ISection,
  PdfTab,
  reader,
  useReaderSnapshot,
} from '@flow/reader/models'

import { Row } from '../Row'
import { PaneView, PaneViewProps } from '../base'

const thumbCaches = new WeakMap<object, Map<number, string>>()

function getThumbCache(pdf: object): Map<number, string> {
  let map = thumbCaches.get(pdf)
  if (!map) {
    map = new Map()
    thumbCaches.set(pdf, map)
  }
  return map
}

export const ImageView: React.FC<PaneViewProps> = (props) => {
  const { focusedBookTab, focusedPdfTab } = useReaderSnapshot()

  if (focusedPdfTab && !focusedBookTab) {
    return (
      <PaneView {...props}>
        <PdfThumbnailGrid tab={reader.focusedPdfTab!} />
      </PaneView>
    )
  }

  const sections = focusedBookTab?.sections?.filter((s) => s.images.length) as
    | ISection[]
    | undefined

  if ((sections?.length ?? 0) > 500) return null

  return (
    <PaneView {...props}>
      <div className="scroll">
        {sections?.map((s) => (
          <Block key={s.href} section={s} />
        ))}
      </div>
    </PaneView>
  )
}

const PdfThumbnailGrid: React.FC<{ tab: PdfTab }> = ({ tab }) => {
  const { pdf, totalPages, currentPage } = useReaderSnapshot()
    .focusedPdfTab ?? {
    pdf: undefined,
    totalPages: 0,
    currentPage: 1,
  }
  const pages = useMemo(
    () => Array.from({ length: totalPages }, (_, i) => i + 1),
    [totalPages],
  )

  if (!pdf || totalPages === 0) return null

  return (
    <div className="scroll grid grid-cols-2 gap-3 p-3">
      {pages.map((pageNum) => (
        <PdfThumbnailCard
          key={pageNum}
          pdf={pdf}
          pageNum={pageNum}
          active={pageNum === currentPage}
          onSelect={() => tab.display(`page:${pageNum}`, true)}
        />
      ))}
    </div>
  )
}

interface PdfThumbnailCardProps {
  pdf: any
  pageNum: number
  active: boolean
  onSelect: () => void
}

const PdfThumbnailCard: React.FC<PdfThumbnailCardProps> = ({
  pdf,
  pageNum,
  active,
  onSelect,
}) => {
  const ref = useRef<HTMLButtonElement>(null)
  const [src, setSrc] = useState<string | null>(
    () => getThumbCache(pdf).get(pageNum) ?? null,
  )

  useEffect(() => {
    if (src) return
    const el = ref.current
    if (!el) return
    let cancelled = false

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        observer.disconnect()

        const cache = getThumbCache(pdf)
        const cached = cache.get(pageNum)
        if (cached) {
          if (!cancelled) setSrc(cached)
          return
        }

        void (async () => {
          try {
            const page = await pdf.getPage(pageNum)
            if (cancelled) return
            const baseVp = page.getViewport({ scale: 1 })
            const thumbScale = Math.min(0.35, 160 / baseVp.width)
            const vp = page.getViewport({ scale: thumbScale })
            const canvas = document.createElement('canvas')
            canvas.width = Math.max(1, Math.floor(vp.width))
            canvas.height = Math.max(1, Math.floor(vp.height))
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            await page.render({ canvas, context: ctx, viewport: vp } as any)
              .promise
            if (cancelled) return
            const url = canvas.toDataURL('image/jpeg', 0.72)
            cache.set(pageNum, url)
            setSrc(url)
          } catch {
            // ignore cancelled thumbnails
          }
        })()
      },
      { rootMargin: '120px' },
    )

    observer.observe(el)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [pdf, pageNum, src])

  return (
    <button
      ref={ref}
      type="button"
      onClick={onSelect}
      className={clsx(
        'group flex flex-col items-center rounded-xl border p-1.5 transition-all',
        active
          ? 'border-primary bg-primary-container/40 ring-primary/30 ring-2'
          : 'border-outline-variant/50 bg-surface1 hover:border-outline',
      )}
    >
      <div className="bg-surface flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-md shadow-sm">
        {src ? (
          <img
            src={src}
            alt={`Page ${pageNum}`}
            className="h-full w-full object-contain"
            draggable={false}
          />
        ) : (
          <span className="text-outline/50 font-mono text-xs">{pageNum}</span>
        )}
      </div>
      <span
        className={clsx(
          'mt-1 font-mono text-[11px] tabular-nums',
          active ? 'text-primary font-semibold' : 'text-outline',
        )}
      >
        {pageNum}
      </span>
    </button>
  )
}

interface BlockProps {
  section: ISection
}
const Block: React.FC<BlockProps> = ({ section }) => {
  const { focusedBookTab } = useReaderSnapshot()
  const [expanded, toggle] = useBoolean(false)

  const resources = focusedBookTab?.epub?.resources
  if (!resources) return null

  const blobs = resources.replacementUrls
  const assets = resources.assets

  return (
    <div>
      <Row badge expanded={expanded} toggle={toggle} subitems={section.images}>
        {section.navitem?.label}
      </Row>

      {expanded && (
        <div>
          {section.images.map((src) => {
            const i = assets.findIndex((a: any) => src.includes(a.href))
            const asset = assets[i]
            const blob = blobs[i]

            if (!blob) return null
            return (
              <img
                className="w-full cursor-pointer px-5 py-2"
                key={i}
                src={blob}
                alt={asset.href}
                onClick={() => {
                  reader.focusedBookTab?.displayFromSelector(
                    `img[src*="${asset.href}"]`,
                    section,
                  )
                }}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

export default ImageView
