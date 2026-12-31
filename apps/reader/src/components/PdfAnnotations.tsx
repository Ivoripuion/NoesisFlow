import clsx from 'clsx'
import { useState } from 'react'
import {
  MdCheck,
  MdClose,
  MdContentCopy,
  MdDeleteOutline,
  MdQuestionAnswer,
  MdStickyNote2,
} from 'react-icons/md'
import { useSnapshot } from 'valtio'

import { Annotation, AnnotationColor, colorMap } from '../annotation'
import { useTranslation } from '../hooks'
import { PdfTab } from '../models'
import { copy, keys } from '../utils'

const swatchDotMap: Record<AnnotationColor, string> = {
  yellow: '#d97706',
  red: '#dc2626',
  green: '#16a34a',
  blue: '#2563eb',
}

interface PdfAnnotationsProps {
  tab: PdfTab
  pageNum: number
  width: number
  height: number
  onAskBook?: (quote: string) => void
}

/**
 * Renders persisted PDF highlights over the current page AND interactive
 * note/edit badges so users can inspect, recolor, edit notes, ask AI, or delete
 * highlights without blocking text selection over highlighted regions.
 */
export const PdfAnnotations: React.FC<PdfAnnotationsProps> = ({
  tab,
  pageNum,
  width,
  height,
  onAskBook,
}) => {
  const { book } = useSnapshot(tab)
  const t = useTranslation('menu')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const annotations = (book.annotations as Annotation[]).filter(
    (a) => a.spine.index === pageNum && a.pdfRects?.length,
  )

  if (!annotations.length) return null

  const active = annotations.find((a) => a.id === activeId)

  const openEditor = (annotation: Annotation) => {
    if (activeId === annotation.id) {
      setActiveId(null)
      return
    }
    setActiveId(annotation.id)
    setNoteDraft(annotation.notes ?? '')
  }

  return (
    <>
      {/* Layer 1: Non-blocking highlight fills (under TextLayer so overlapping text stays 100% selectable) */}
      <div className="pointer-events-none absolute inset-0 z-[1]">
        {annotations.map((annotation) =>
          annotation.pdfRects?.map((rect, i) => (
            <div
              key={`${annotation.id}-${i}`}
              className="absolute rounded-[2px]"
              style={{
                left: rect.x * width,
                top: rect.y * height,
                width: rect.width * width,
                height: rect.height * height,
                backgroundColor: colorMap[annotation.color],
              }}
            />
          )),
        )}
      </div>

      {/* Layer 2: Tiny clickable corner note/action chips (above TextLayer, never covers text) */}
      <div className="pointer-events-none absolute inset-0 z-[4]">
        {annotations.map((annotation) => {
          const first = annotation.pdfRects?.[0]
          if (!first) return null
          const anchorX = Math.min(
            width - 20,
            Math.max(2, (first.x + first.width) * width - 4),
          )
          const anchorY = Math.max(2, first.y * height - 8)
          const hasNote = Boolean(annotation.notes?.trim())
          const isOpen = activeId === annotation.id

          return (
            <button
              key={`badge-${annotation.id}`}
              type="button"
              title={
                hasNote
                  ? annotation.notes
                  : `${t('annotate')}: ${annotation.text.slice(0, 60)}`
              }
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                openEditor(annotation)
              }}
              className={clsx(
                'shadow-1 pointer-events-auto absolute flex h-4 w-4 items-center justify-center rounded-full transition-transform hover:scale-125',
                isOpen
                  ? 'ring-primary scale-125 ring-2'
                  : hasNote
                  ? 'opacity-95'
                  : 'opacity-55 hover:opacity-100',
              )}
              style={{
                left: anchorX,
                top: anchorY,
                backgroundColor: swatchDotMap[annotation.color],
                color: '#ffffff',
              }}
            >
              {hasNote && <MdStickyNote2 size={10} />}
            </button>
          )
        })}

        {/* Floating Interactive Annotation Editor Popover */}
        {active && active.pdfRects?.[0] && (
          <div
            className="bg-surface/95 text-on-surface border-outline-variant/70 shadow-3 pointer-events-auto absolute z-30 w-72 rounded-2xl border p-3 backdrop-blur-md"
            style={{
              left: Math.max(
                8,
                Math.min(
                  active.pdfRects[0].x * width,
                  Math.max(8, width - 296),
                ),
              ),
              top: Math.max(
                8,
                Math.min(
                  (active.pdfRects[0].y + active.pdfRects[0].height) * height +
                    8,
                  Math.max(8, height - 220),
                ),
              ),
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {keys(colorMap).map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => {
                      tab.putAnnotation(
                        active.type,
                        active.cfi,
                        color,
                        active.text,
                        noteDraft,
                        active.pdfRects ? [...active.pdfRects] : undefined,
                      )
                    }}
                    className={clsx(
                      'h-4 w-4 rounded-full transition-transform hover:scale-110',
                      active.color === color &&
                        'ring-primary ring-2 ring-offset-1',
                    )}
                    style={{ backgroundColor: swatchDotMap[color] }}
                  />
                ))}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title={copiedId === active.id ? t('copied') : t('copy')}
                  onClick={() => {
                    copy(active.text)
                    setCopiedId(active.id)
                    window.setTimeout(() => setCopiedId(null), 1200)
                  }}
                  className="text-outline hover:text-on-surface rounded p-0.5"
                >
                  {copiedId === active.id ? (
                    <MdCheck
                      size={15}
                      className="text-emerald-600 dark:text-emerald-400"
                    />
                  ) : (
                    <MdContentCopy size={15} />
                  )}
                </button>
                {onAskBook && (
                  <button
                    type="button"
                    title={t('ask_book')}
                    onClick={() => {
                      setActiveId(null)
                      onAskBook(active.text)
                    }}
                    className="text-primary hover:bg-primary/10 rounded p-0.5"
                  >
                    <MdQuestionAnswer size={15} />
                  </button>
                )}
                <button
                  type="button"
                  title={t('delete')}
                  onClick={() => {
                    tab.removeAnnotation(active.cfi)
                    setActiveId(null)
                  }}
                  className="text-outline hover:text-error rounded p-0.5"
                >
                  <MdDeleteOutline size={16} />
                </button>
                <button
                  type="button"
                  title={t('close')}
                  onClick={() => setActiveId(null)}
                  className="text-outline hover:text-on-surface rounded p-0.5"
                >
                  <MdClose size={15} />
                </button>
              </div>
            </div>

            <div className="line-clamp-2 border-primary/40 text-outline mb-2 border-l-2 pl-2 text-xs leading-relaxed">
              {active.text}
            </div>

            <textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              rows={3}
              placeholder={t('annotate')}
              className="bg-surface1 ring-outline-variant/70 focus:ring-primary text-on-surface typescale-body-small w-full resize-none rounded-lg p-2 outline-none ring-1"
            />

            <div className="mt-2 flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  tab.putAnnotation(
                    active.type,
                    active.cfi,
                    active.color,
                    active.text,
                    noteDraft.trim() || undefined,
                    active.pdfRects ? [...active.pdfRects] : undefined,
                  )
                  setActiveId(null)
                }}
                className="bg-primary text-on-primary typescale-label-small rounded-lg px-3 py-1 font-medium hover:opacity-90"
              >
                {t('update')}
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  )
}
