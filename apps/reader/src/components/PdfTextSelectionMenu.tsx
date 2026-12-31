import { Overlay } from '@literal-ui/core'
import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MdAutoAwesome,
  MdCheck,
  MdCopyAll,
  MdMenuBook,
  MdOutlineAddBox,
  MdOutlineEdit,
  MdOutlineIndeterminateCheckBox,
  MdQuestionAnswer,
  MdSearch,
  MdTranslate,
} from 'react-icons/md'

import { Annotation, colorMap, PdfRect, typeMap } from '../annotation'
import { useSetAction, useTranslation } from '../hooks'
import { PdfTab } from '../models'
import { scale } from '../platform'
import { useSettings } from '../state'
import { copy, keys } from '../utils'
import {
  buildPdfAnnotationLocator,
  extractSelectionText,
  findSelectionPageElement,
  selectionToNormalizedRects,
} from '../utils/pdfSelection'

import { Button, IconButton } from './Button'
import { TextField } from './Form'
import { SelectionAIMode, TranslatePopup } from './TranslatePopup'

interface SelectionData {
  text: string
  surroundingText: string
  anchorRect: DOMRect
  rects: PdfRect[]
  locator: string
  pageNum: number
  existing?: Annotation
  wrapperRect: DOMRect
}

const swatchDotMap: Record<keyof typeof colorMap, string> = {
  yellow: '#d97706',
  red: '#dc2626',
  green: '#16a34a',
  blue: '#2563eb',
}

// PDF anchorRect is already in main-window viewport coordinates (not iframe-relative).
const ZERO_RECT = {
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  x: 0,
  y: 0,
  toJSON() {
    return {}
  },
} as DOMRect

interface PdfTextSelectionMenuProps {
  tab: PdfTab
  scrollContainerRef: React.RefObject<HTMLDivElement>
  wrapperRef: React.RefObject<HTMLDivElement>
  onAskBook?: (quote: string) => void
}

export const PdfTextSelectionMenu: React.FC<PdfTextSelectionMenuProps> = ({
  tab,
  scrollContainerRef,
  wrapperRef,
  onAskBook,
}) => {
  const [settings] = useSettings()
  const [selectionData, setSelectionData] = useState<SelectionData | null>(null)
  const [aiMode, setAiMode] = useState<SelectionAIMode | null>(null)
  const [annotate, setAnnotate] = useState(false)
  const [copied, setCopied] = useState(false)
  const [menuSize, setMenuSize] = useState({ width: 290, height: 102 })
  const menuRef = useRef<HTMLDivElement>(null)
  const notesRef = useRef<HTMLInputElement>(null)
  const t = useTranslation('menu')
  const setAction = useSetAction()

  const menuEnabled = settings.enableTextSelectionMenu !== false

  const clearMenu = useCallback((clearNativeSelection = false) => {
    if (clearNativeSelection) {
      window.getSelection()?.removeAllRanges()
    }
    setSelectionData(null)
    setAiMode(null)
    setAnnotate(false)
    setCopied(false)
  }, [])

  // Read live PDF selection from DOM cleanly across multi-page continuous scroll
  const captureSelection = useCallback(() => {
    if (!menuEnabled) return
    const container = scrollContainerRef.current
    const wrapper = wrapperRef.current
    if (!container || !wrapper) return

    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      // Only clear if user isn't actively typing notes or reading AI popup
      if (!annotate && !aiMode) {
        setSelectionData(null)
      }
      return
    }

    const range = sel.getRangeAt(0)
    const pageEl = findSelectionPageElement(range, container)
    if (!pageEl) return

    const pageNum = Number(pageEl.dataset.page)
    if (!pageNum) return

    const text = extractSelectionText(sel, range)
    if (!text) return

    const clientRects = [...range.getClientRects()].filter(
      (r) => r.width > 1 && r.height > 1,
    )
    const anchorRect =
      clientRects[clientRects.length - 1] ?? range.getBoundingClientRect()
    if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0))
      return

    const rects = selectionToNormalizedRects(range, pageEl)
    if (!rects.length) return

    const existing = (tab.book.annotations as Annotation[]).find(
      (a) => a.spine.index === pageNum && a.text.trim() === text,
    )
    const locator =
      existing?.cfi ?? buildPdfAnnotationLocator(pageNum, rects, text)
    const surroundingText =
      pageEl
        .querySelector('.textLayer')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1400) ?? ''

    setSelectionData({
      text,
      surroundingText,
      anchorRect,
      rects,
      locator,
      pageNum,
      existing,
      wrapperRect: wrapper.getBoundingClientRect(),
    })
    setAiMode(null)
    setAnnotate(false)
    setCopied(false)
  }, [menuEnabled, scrollContainerRef, wrapperRef, tab, annotate, aiMode])

  // Attach listeners to `document` (fixes stale ref bug when containerRef.current was null on mount)
  useEffect(() => {
    let timer: number | null = null

    const isInsidePopupOrMenu = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null
      if (!el) return false
      return Boolean(
        menuRef.current?.contains(el) ||
          el.closest('[data-selection-popup="true"]'),
      )
    }

    const onPointerUp = (e: MouseEvent) => {
      // Never disturb an open TranslatePopup or Annotation editor!
      if (aiMode || annotate || isInsidePopupOrMenu(e.target)) return
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        captureSelection()
      }, 20)
    }

    const onPointerDown = (e: MouseEvent) => {
      // Let clicking inside the PDF start a fresh selection immediately without an extra click!
      if (isInsidePopupOrMenu(e.target)) return
      if (!aiMode && !annotate) {
        setSelectionData(null)
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectionData) {
        clearMenu(true)
      }
    }

    // Intercept native Ctrl+C / Cmd+C inside PDF so clipboard always receives clean readable text!
    const onCopy = (e: ClipboardEvent) => {
      if (isInsidePopupOrMenu(e.target)) return
      const container = scrollContainerRef.current
      if (!container) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      const anchorEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement
      if (anchorEl?.closest('[data-selection-popup="true"]')) return
      if (!findSelectionPageElement(range, container)) return

      const cleaned = extractSelectionText(sel, range)
      if (cleaned && e.clipboardData) {
        e.clipboardData.setData('text/plain', cleaned)
        e.preventDefault()
      }
    }

    document.addEventListener('mouseup', onPointerUp)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('copy', onCopy)

    return () => {
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('mouseup', onPointerUp)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('copy', onCopy)
    }
  }, [
    captureSelection,
    clearMenu,
    scrollContainerRef,
    selectionData,
    aiMode,
    annotate,
  ])

  // Hide detached selection pill while scrolling (keep open if user is viewing AI popup or editing notes)
  useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return
    const onScroll = () => {
      if (selectionData && !aiMode && !annotate) {
        setSelectionData(null)
      }
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => container.removeEventListener('scroll', onScroll)
  }, [scrollContainerRef, selectionData, aiMode, annotate])

  if (!selectionData) return null

  const {
    text,
    surroundingText,
    anchorRect,
    rects,
    locator,
    existing,
    wrapperRect,
  } = selectionData

  const ICON_SIZE = scale(20, 22)

  const save = (
    type: keyof typeof typeMap,
    color: keyof typeof colorMap,
    customNotes?: string,
  ) => {
    tab.putAnnotation(
      type,
      locator,
      color,
      text,
      customNotes ?? notesRef.current?.value,
      rects,
    )
    clearMenu(true)
  }

  const handleCopy = () => {
    copy(text)
    setCopied(true)
    window.setTimeout(() => {
      clearMenu(true)
    }, 350)
  }

  const margin = 10
  const rawLeft =
    anchorRect.left -
    wrapperRect.left +
    anchorRect.width / 2 -
    menuSize.width / 2
  const clampedLeft = Math.max(
    margin,
    Math.min(rawLeft, wrapperRect.width - menuSize.width - margin),
  )

  const aboveTop = anchorRect.top - wrapperRect.top - menuSize.height - 10
  const belowTop = anchorRect.bottom - wrapperRect.top + 10
  const clampedTop =
    aboveTop >= margin
      ? aboveTop
      : Math.max(
          margin,
          Math.min(belowTop, wrapperRect.height - menuSize.height - margin),
        )

  return (
    <>
      {annotate && (
        <Overlay
          className="!z-40 !bg-transparent"
          onMouseDown={() => clearMenu(true)}
        />
      )}

      {!aiMode && (
        <div
          ref={(el) => {
            ;(
              menuRef as React.MutableRefObject<HTMLDivElement | null>
            ).current = el
            if (!el) return
            if (
              el.offsetWidth !== menuSize.width ||
              el.offsetHeight !== menuSize.height
            ) {
              setMenuSize({ width: el.offsetWidth, height: el.offsetHeight })
            }
          }}
          className="bg-surface/95 text-on-surface-variant border-outline-variant/60 shadow-3 absolute z-50 rounded-2xl border p-2.5 backdrop-blur-md"
          style={{
            left: `${clampedLeft}px`,
            top: `${clampedTop}px`,
          }}
          // Prevent mousedown/mouseup from collapsing selection or re-triggering captureSelection
          onMouseDown={(e) => {
            if (!annotate) e.preventDefault()
            e.stopPropagation()
          }}
          onMouseUp={(e) => e.stopPropagation()}
        >
          {annotate ? (
            <div className="mb-2.5">
              <TextField
                mRef={notesRef}
                as="textarea"
                name="notes"
                defaultValue={existing?.notes}
                hideLabel
                className="h-36 w-72"
                autoFocus
              />
            </div>
          ) : (
            <div className="text-on-surface-variant border-outline-variant/40 mb-2.5 flex items-center gap-0.5 border-b pb-2">
              <IconButton
                title={copied ? t('copied') : t('copy')}
                Icon={copied ? MdCheck : MdCopyAll}
                size={ICON_SIZE}
                className={
                  copied ? 'text-emerald-600 dark:text-emerald-400' : ''
                }
                onClick={handleCopy}
              />
              <IconButton
                title={t('search_in_book')}
                Icon={MdSearch}
                size={ICON_SIZE}
                onClick={() => {
                  setAction('search')
                  tab.setKeyword(text)
                  clearMenu(true)
                }}
              />
              <div className="bg-outline-variant/50 mx-1 h-4 w-px" />
              <IconButton
                title={t('translate')}
                Icon={MdTranslate}
                size={ICON_SIZE}
                className="text-primary"
                onClick={() => setAiMode('translate')}
              />
              <IconButton
                title={t('explain')}
                Icon={MdAutoAwesome}
                size={ICON_SIZE}
                className="text-primary"
                onClick={() => setAiMode('explain')}
              />
              <IconButton
                title={t('dictionary')}
                Icon={MdMenuBook}
                size={ICON_SIZE}
                className="text-primary"
                onClick={() => setAiMode('dictionary')}
              />
              {onAskBook && (
                <IconButton
                  title={t('ask_book')}
                  Icon={MdQuestionAnswer}
                  size={ICON_SIZE}
                  className="text-primary"
                  onClick={() => {
                    clearMenu(true)
                    onAskBook(text)
                  }}
                />
              )}
              <div className="bg-outline-variant/50 mx-1 h-4 w-px" />
              <IconButton
                title={t('annotate')}
                Icon={MdOutlineEdit}
                size={ICON_SIZE}
                onClick={() => setAnnotate(true)}
              />
              {tab.isDefined(text) ? (
                <IconButton
                  title={t('undefine')}
                  Icon={MdOutlineIndeterminateCheckBox}
                  size={ICON_SIZE}
                  onClick={() => {
                    tab.undefine(text)
                    clearMenu(true)
                  }}
                />
              ) : (
                <IconButton
                  title={t('define')}
                  Icon={MdOutlineAddBox}
                  size={ICON_SIZE}
                  onClick={() => {
                    tab.define([text])
                    clearMenu(true)
                  }}
                />
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            {keys(typeMap).map((type) => (
              <div
                key={type}
                className="flex items-center justify-around gap-2"
              >
                {keys(colorMap).map((color) => {
                  const isActive =
                    existing?.type === type && existing?.color === color
                  return (
                    <button
                      key={color}
                      type="button"
                      title={`${type} · ${color}`}
                      onClick={() => save(type, color)}
                      className={clsx(
                        'flex h-7 w-7 items-center justify-center rounded-full transition-transform hover:scale-110',
                        isActive && 'ring-primary ring-2 ring-offset-1',
                      )}
                      style={{
                        [typeMap[type].style]: colorMap[color],
                      }}
                    >
                      <span
                        className="h-3.5 w-3.5 rounded-full shadow-sm"
                        style={{ backgroundColor: swatchDotMap[color] }}
                      />
                    </button>
                  )
                })}
              </div>
            ))}
          </div>

          {annotate && (
            <div className="mt-3 flex items-center gap-2">
              {existing && (
                <Button
                  compact
                  variant="secondary"
                  onClick={() => {
                    tab.removeAnnotation(locator)
                    clearMenu(true)
                  }}
                >
                  {t('delete')}
                </Button>
              )}
              <Button
                className="ml-auto"
                compact
                onClick={() =>
                  save(
                    existing?.type ?? 'highlight',
                    existing?.color ?? 'yellow',
                  )
                }
              >
                {t(existing ? 'update' : 'create')}
              </Button>
            </div>
          )}
        </div>
      )}

      {aiMode && (
        <TranslatePopup
          text={text}
          surroundingText={surroundingText}
          anchorRect={anchorRect}
          containerRect={wrapperRect}
          viewRect={ZERO_RECT}
          initialMode={aiMode}
          bookTitle={tab.title.replace(/\.pdf$/i, '')}
          onSaveAsNote={(noteText) => {
            tab.putAnnotation(
              existing?.type ?? 'highlight',
              locator,
              existing?.color ?? 'yellow',
              text,
              noteText,
              rects,
            )
          }}
          onAskBook={
            onAskBook
              ? (quote) => {
                  clearMenu(true)
                  onAskBook(quote)
                }
              : undefined
          }
          onClose={() => {
            clearMenu(false)
          }}
        />
      )}
    </>
  )
}
