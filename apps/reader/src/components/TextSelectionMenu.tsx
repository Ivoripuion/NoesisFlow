import clsx from 'clsx'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import FocusLock from 'react-focus-lock'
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
import { useSnapshot } from 'valtio'

import { typeMap, colorMap } from '../annotation'
import {
  hasSelection,
  isForwardSelection,
  useMobile,
  useSetAction,
  useTextSelection,
  useTranslation,
  useTypography,
} from '../hooks'
import { BookTab } from '../models'
import { isTouchScreen, scale } from '../platform'
import { useSettings } from '../state'
import { copy, keys, last } from '../utils'

import { Button, IconButton } from './Button'
import { TextField } from './Form'
import { SelectionAIMode, TranslatePopup } from './TranslatePopup'
import { layout, LayoutAnchorMode, LayoutAnchorPosition } from './base'

interface TextSelectionMenuProps {
  tab: BookTab
  onAskBook?: (quote: string) => void
}
export const TextSelectionMenu: React.FC<TextSelectionMenuProps> = ({
  tab,
  onAskBook,
}) => {
  // Subscribe to `iframe` too so chapter navigation re-binds `useTextSelection` immediately
  const { rendition, iframe, annotationRange } = useSnapshot(tab)
  const [settings] = useSettings()

  const view = useCallback(() => {
    const views = rendition?.manager?.views?._views
    if (!views || views.length === 0) return undefined
    return (
      views.find((v: any) => hasSelection(v?.window?.getSelection())) ??
      views.find((v: any) => v?.window === iframe) ??
      views[0]
    )
  }, [rendition, iframe])

  const win = (view()?.window as Window | undefined) ?? iframe
  const [selection, setSelection] = useTextSelection(win)

  if (settings.enableTextSelectionMenu === false) {
    return null
  }

  const el = view()?.element as HTMLElement | undefined
  if (!el) return null

  const range =
    selection && selection.rangeCount > 0
      ? selection.getRangeAt(0)
      : annotationRange
  if (!range) return null

  const forward = isTouchScreen
    ? false
    : selection
    ? isForwardSelection(selection)
    : true

  const rects = [...range.getClientRects()].filter((r) => Math.round(r.width))
  const anchorRect = rects && (forward ? last(rects) : rects[0])
  if (!anchorRect) return null

  const contents = range.cloneContents()
  const text = contents.textContent?.trim()
  if (!text) return null

  const surroundingText = (
    view()?.document?.body?.textContent ??
    el.textContent ??
    ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400)

  return (
    <TextSelectionMenuRenderer
      tab={tab}
      range={range as Range}
      anchorRect={anchorRect}
      containerRect={el.parentElement!.getBoundingClientRect()}
      viewRect={el.getBoundingClientRect()}
      text={text}
      surroundingText={surroundingText}
      iframeDoc={view()?.document ?? null}
      forward={forward}
      onAskBook={onAskBook}
      hide={() => {
        if (selection) {
          selection.removeAllRanges()
          setSelection(undefined)
        }
        if (tab.annotationRange) {
          tab.annotationRange = undefined
        }
      }}
    />
  )
}

const ICON_SIZE = scale(20, 24)

const swatchDotMap: Record<keyof typeof colorMap, string> = {
  yellow: '#d97706',
  red: '#dc2626',
  green: '#16a34a',
  blue: '#2563eb',
}

interface TextSelectionMenuRendererProps {
  tab: BookTab
  range: Range
  anchorRect: DOMRect
  containerRect: DOMRect
  viewRect: DOMRect
  text: string
  surroundingText: string
  iframeDoc: Document | null
  forward: boolean
  onAskBook?: (quote: string) => void
  hide: () => void
}
const TextSelectionMenuRenderer: React.FC<TextSelectionMenuRendererProps> = ({
  tab,
  range,
  anchorRect,
  containerRect,
  viewRect,
  forward,
  text,
  surroundingText,
  iframeDoc,
  onAskBook,
  hide,
}) => {
  const setAction = useSetAction()
  const ref = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [copiedFlash, setCopiedFlash] = useState(false)
  const mobile = useMobile()
  const t = useTranslation('menu')

  const cfi = tab.rangeToCfi(range)
  const annotation = tab.book.annotations.find((a) => a.cfi === cfi)
  const [annotate, setAnnotate] = useState(!!annotation)
  const [aiMode, setAiMode] = useState<SelectionAIMode | null>(null)

  const position = forward
    ? LayoutAnchorPosition.Before
    : LayoutAnchorPosition.After

  const { zoom } = useTypography(tab)
  const endContainer = forward ? range.endContainer : range.startContainer
  const _lineHeight = parseFloat(
    getComputedStyle(endContainer.parentElement!).lineHeight,
  )
  const lineHeight = isNaN(_lineHeight)
    ? anchorRect.height
    : _lineHeight * (zoom ?? 1)

  useLayoutEffect(() => {
    if (aiMode) return
    const el = menuRef.current
    if (!el) return
    setWidth(el.clientWidth)
    setHeight(el.clientHeight)
  }, [aiMode, annotate, text])

  // Dismiss on Escape or outside left-click WITHOUT blocking native iframe
  // focus, native Ctrl+C / Cmd+C, or right-click Context Menu Copy!
  useEffect(() => {
    if (aiMode) return

    const flashCopied = () => {
      setCopiedFlash(true)
      window.setTimeout(() => setCopiedFlash(false), 1200)
    }

    const onParentMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = e.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      hide()
    }

    const onIframeMouseDown = (e: MouseEvent) => {
      // Preserve selection on right-click (button 2) so native "Copy" works!
      if (e.button !== 0) return
      hide()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        hide()
        return
      }
      // Show subtle visual confirmation when user copies via Ctrl+C / Cmd+C
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.code === 'KeyC' || e.key.toLowerCase() === 'c')
      ) {
        const target = e.target as HTMLElement | null
        const inEditable =
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable)
        if (!inEditable) {
          flashCopied()
        }
      }
    }

    document.addEventListener('mousedown', onParentMouseDown)
    document.addEventListener('keydown', onKeyDown)
    if (iframeDoc && iframeDoc !== document) {
      iframeDoc.addEventListener('mousedown', onIframeMouseDown)
      iframeDoc.addEventListener('keydown', onKeyDown)
    }

    return () => {
      document.removeEventListener('mousedown', onParentMouseDown)
      document.removeEventListener('keydown', onKeyDown)
      if (iframeDoc && iframeDoc !== document) {
        iframeDoc.removeEventListener('mousedown', onIframeMouseDown)
        iframeDoc.removeEventListener('keydown', onKeyDown)
      }
    }
  }, [aiMode, iframeDoc, hide])

  return (
    // Only lock focus when actively typing a note so normal text selection
    // keeps native focus inside the ePub iframe (making Ctrl+C / Cmd+C instant).
    <FocusLock disabled={mobile || !annotate || Boolean(aiMode)}>
      {!aiMode && (
        <div
          ref={menuRef}
          data-selection-popup="true"
          className="bg-surface/95 text-on-surface-variant border-outline-variant/60 shadow-3 absolute z-50 rounded-2xl border p-2.5 backdrop-blur-md focus:outline-none"
          style={{
            left: layout(containerRect.width, width, {
              offset: anchorRect.left + viewRect.left - containerRect.left,
              size: anchorRect.width,
              mode: LayoutAnchorMode.ALIGN,
              position,
            }),
            top: layout(containerRect.height, height, {
              offset: anchorRect.top - (lineHeight - anchorRect.height) / 2,
              size: lineHeight,
              position,
            }),
          }}
          onMouseDown={(e) => {
            // Keep iframe focus & highlight intact when interacting with toolbar buttons
            if (!annotate) {
              e.preventDefault()
            }
            e.stopPropagation()
          }}
        >
          {annotate ? (
            <div className="mb-2.5">
              <TextField
                mRef={ref}
                as="textarea"
                name="notes"
                defaultValue={annotation?.notes}
                hideLabel
                className="h-36 w-72"
                autoFocus
              />
            </div>
          ) : (
            <div className="text-on-surface-variant border-outline-variant/40 mb-2.5 flex items-center gap-0.5 border-b pb-2">
              <IconButton
                title={copiedFlash ? t('copied') : t('copy')}
                Icon={copiedFlash ? MdCheck : MdCopyAll}
                size={ICON_SIZE}
                className={clsx(
                  copiedFlash && 'text-emerald-600 dark:text-emerald-400',
                )}
                onClick={() => {
                  void copy(text)
                  hide()
                }}
              />
              <IconButton
                title={t('search_in_book')}
                Icon={MdSearch}
                size={ICON_SIZE}
                onClick={() => {
                  hide()
                  setAction('search')
                  tab.setKeyword(text)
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
                    hide()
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
                    hide()
                    tab.undefine(text)
                  }}
                />
              ) : (
                <IconButton
                  title={t('define')}
                  Icon={MdOutlineAddBox}
                  size={ICON_SIZE}
                  onClick={() => {
                    hide()
                    tab.define([text])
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
                    annotation?.type === type && annotation?.color === color
                  return (
                    <button
                      key={color}
                      type="button"
                      title={`${type} · ${color}`}
                      onClick={() => {
                        tab.putAnnotation(
                          type,
                          cfi,
                          color,
                          text,
                          ref.current?.value,
                        )
                        hide()
                      }}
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
              {annotation && (
                <Button
                  compact
                  variant="secondary"
                  onClick={() => {
                    tab.removeAnnotation(cfi)
                    hide()
                  }}
                >
                  {t('delete')}
                </Button>
              )}
              <Button
                className="ml-auto"
                compact
                onClick={() => {
                  tab.putAnnotation(
                    annotation?.type ?? 'highlight',
                    cfi,
                    annotation?.color ?? 'yellow',
                    text,
                    ref.current?.value,
                  )
                  hide()
                }}
              >
                {t(annotation ? 'update' : 'create')}
              </Button>
            </div>
          )}
        </div>
      )}

      {aiMode && (
        <TranslatePopup
          text={text}
          surroundingText={surroundingText}
          extraOutsideTarget={iframeDoc}
          anchorRect={anchorRect}
          containerRect={containerRect}
          viewRect={viewRect}
          initialMode={aiMode}
          bookTitle={tab.title.replace(/\.epub$/i, '')}
          onSaveAsNote={(noteText) => {
            tab.putAnnotation(
              annotation?.type ?? 'highlight',
              cfi,
              annotation?.color ?? 'yellow',
              text,
              noteText,
            )
          }}
          onAskBook={
            onAskBook
              ? (quote) => {
                  hide()
                  onAskBook(quote)
                }
              : undefined
          }
          onClose={() => {
            setAiMode(null)
            hide()
          }}
        />
      )}
    </FocusLock>
  )
}
