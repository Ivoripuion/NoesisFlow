import { useEventListener } from '@literal-ui/hooks'
import clsx from 'clsx'
import React, {
  ComponentProps,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import {
  MdChevronLeft,
  MdChevronRight,
  MdFilterBAndW,
  MdPictureAsPdf,
  MdUndo,
  MdWebAsset,
} from 'react-icons/md'
import { RiBookLine } from 'react-icons/ri'
import { PhotoSlider } from 'react-photo-view'
import { useSetRecoilState } from 'recoil'
import { useSnapshot } from 'valtio'

import { RenditionSpread } from '@flow/epubjs/types/rendition'
import { navbarState } from '@flow/reader/state'

import { db } from '../db'
import { handleFiles } from '../file'
import {
  hasSelection,
  useBackground,
  useColorScheme,
  useDisablePinchZooming,
  useEink,
  useMobile,
  useSync,
  useTranslation,
  useTypography,
} from '../hooks'
import { BookTab, PdfTab, reader, useReaderSnapshot } from '../models'
import { isTouchScreen } from '../platform'
import { updateCustomStyle } from '../styles'
import { copy } from '../utils'
import { prewarmFlowWasm } from '../utils/flowWasm'

import { AIAssistant, PendingChatPrompt } from './AIAssistant'
import {
  getClickedAnnotation,
  setClickedAnnotation,
  Annotations,
} from './Annotation'
import { PdfPane } from './PdfPane'
import { Tab } from './Tab'
import { TextSelectionMenu } from './TextSelectionMenu'
import { DropZone, SplitView, useDndContext, useSplitViewItem } from './base'
import * as pages from './pages'

function handleKeyDown(tab?: BookTab | PdfTab) {
  return (e: KeyboardEvent) => {
    const target = e.target as HTMLElement
    if (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable
    ) {
      return
    }

    try {
      switch (e.code) {
        case 'ArrowLeft':
        case 'ArrowUp':
          tab?.prev()
          break
        case 'ArrowRight':
        case 'ArrowDown':
          tab?.next()
          break
        case 'Space':
          e.shiftKey ? tab?.prev() : tab?.next()
      }
    } catch (error) {
      // ignore `rendition is undefined` error
    }
  }
}

export function ReaderGridView() {
  const { groups, showingHome } = useReaderSnapshot()

  useEventListener(
    'keydown',
    showingHome
      ? () => undefined
      : handleKeyDown(reader.focusedBookTab ?? reader.focusedPdfTab),
  )

  if (!groups.length) return null
  return (
    <div className={clsx('h-full w-full', showingHome && 'hidden')}>
      <SplitView className={clsx('ReaderGridView')}>
        {groups.map(({ id }, i) => (
          <ReaderGroup key={id} index={i} />
        ))}
      </SplitView>
    </div>
  )
}

interface ReaderGroupProps {
  index: number
}
function ReaderGroup({ index }: ReaderGroupProps) {
  const group = reader.groups[index]!
  const { focusedIndex, groups } = useReaderSnapshot()
  const { tabs, selectedIndex } = useSnapshot(group)
  const t = useTranslation()

  const { size } = useSplitViewItem(`${ReaderGroup.name}.${index}`, {
    // to disable sash resize
    visible: false,
  })

  const handleMouseDown = useCallback(() => {
    reader.selectGroup(index)
  }, [index])

  return (
    <div
      className="ReaderGroup flex flex-1 flex-col overflow-hidden focus:outline-none"
      onMouseDown={handleMouseDown}
      style={{ width: size }}
    >
      {groups.length > 1 && (
        <Tab.List
          className="hidden sm:flex"
          onDelete={() => reader.removeGroup(index)}
        >
          {tabs.map((tab, i) => {
            const selected = i === selectedIndex
            const focused = index === focusedIndex && selected
            return (
              <Tab
                key={tab.id}
                selected={selected}
                focused={focused}
                onClick={() => reader.selectTab(index, i)}
                onDelete={() => reader.removeTab(i, index)}
                Icon={
                  tab instanceof BookTab
                    ? RiBookLine
                    : tab instanceof PdfTab
                    ? MdPictureAsPdf
                    : MdWebAsset
                }
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', `${index},${i}`)
                }}
              >
                {tab.isBook || tab.isPdf ? tab.title : t(`${tab.title}.title`)}
              </Tab>
            )
          })}
        </Tab.List>
      )}

      <DropZone
        className={clsx('flex-1', isTouchScreen || 'h-0')}
        split
        onDrop={async (e, position) => {
          // read `e.dataTransfer` first to avoid get empty value after `await`
          const files = e.dataTransfer.files
          let tabs = []

          if (files.length) {
            tabs = await handleFiles(files)
          } else {
            const text = e.dataTransfer.getData('text/plain')
            const fromTab = text.includes(',')

            if (fromTab) {
              const indexes = text.split(',')
              const groupIdx = Number(indexes[0])

              if (index === groupIdx) {
                if (group.tabs.length === 1) return
                if (position === 'universe') return
              }

              const tabIdx = Number(indexes[1])
              const tab = reader.removeTab(tabIdx, groupIdx)
              if (tab) tabs.push(tab)
            } else {
              const id = text
              const tabParam =
                Object.values(pages).find((p) => p.displayName === id) ??
                (await db?.books.get(id))
              if (tabParam) tabs.push(tabParam)
            }
          }

          if (tabs.length) {
            switch (position) {
              case 'left':
                reader.addGroup(tabs, index)
                break
              case 'right':
                reader.addGroup(tabs, index + 1)
                break
              default:
                tabs.forEach((t) => reader.addTab(t, index))
            }
          }
        }}
      >
        {group.tabs.map((tab, i) => (
          <PaneContainer active={i === selectedIndex} key={tab.id}>
            {tab instanceof BookTab ? (
              <BookPane tab={tab} onMouseDown={handleMouseDown} />
            ) : tab instanceof PdfTab ? (
              <PdfPane tab={tab} onMouseDown={handleMouseDown} />
            ) : (
              <tab.Component />
            )}
          </PaneContainer>
        ))}
      </DropZone>
    </div>
  )
}

interface PaneContainerProps {
  active: boolean
}
const PaneContainer: React.FC<PaneContainerProps> = ({ active, children }) => {
  return <div className={clsx('h-full', active || 'hidden')}>{children}</div>
}

interface BookPaneProps {
  tab: BookTab
  onMouseDown: () => void
}

function BookPane({ tab, onMouseDown }: BookPaneProps) {
  const ref = useRef<HTMLDivElement>(null)
  const prevSize = useRef(0)
  const typography = useTypography(tab)
  const { dark } = useColorScheme()
  const { eink } = useEink()
  const [background] = useBackground()

  const { iframe, rendition, rendered, container } = useSnapshot(tab)

  useEffect(() => {
    prewarmFlowWasm()
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el) return

    let rafId = 0
    const observer = new ResizeObserver(([e]) => {
      const size = e?.contentRect.width ?? 0
      // `display: hidden` will lead `rect` to 0
      if (size !== 0 && prevSize.current !== 0) {
        if (rafId) cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(() => {
          rafId = 0
          reader.resize()
        })
      }
      prevSize.current = size
    })

    observer.observe(el)

    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [])

  useSync(tab)

  const setNavbar = useSetRecoilState(navbarState)
  const mobile = useMobile()

  const applyCustomStyle = useCallback(() => {
    const contents = rendition?.getContents()[0]
    updateCustomStyle(contents, typography)
    if (contents) {
      const doc = contents.document
      if (eink) {
        contents.addStylesheetCss(
          `
            body, p, div, span, li, h1, h2, h3, h4, h5, h6, blockquote {
              color: #1c1b19 !important;
              -webkit-font-smoothing: antialiased;
            }
            a:any-link {
              color: #1c1b19 !important;
              text-decoration: underline !important;
            }
            img, svg {
              filter: grayscale(100%) contrast(1.08) !important;
            }
            ::selection {
              background-color: rgba(28, 27, 25, 0.2) !important;
            }
          `,
          'eink-mode',
        )
      } else {
        // epub.js ignores empty CSS strings in addStylesheetCss, so remove the style tag explicitly!
        doc?.getElementById('epubjs-inserted-css-eink-mode')?.remove()
        if (dark) {
          contents.addStylesheetCss(
            `
              body, p, div, span, li, h1, h2, h3, h4, h5, h6, blockquote {
                color: #cfd8dc !important;
              }
              a:any-link {
                color: #7cc4fa !important;
              }
              img {
                filter: brightness(0.88) contrast(1.04);
                border-radius: 4px;
              }
            `,
            'dark-mode-override',
          )
        } else {
          doc
            ?.getElementById('epubjs-inserted-css-dark-mode-override')
            ?.remove()
        }
      }
    }
  }, [rendition, typography, eink, dark])

  useEffect(() => {
    tab.onRender = applyCustomStyle
  }, [applyCustomStyle, tab])

  useEffect(() => {
    if (ref.current) tab.render(ref.current)
  }, [tab])

  useEffect(() => {
    /**
     * when `spread` changes, we should call `spread()` to re-layout,
     * then call {@link updateCustomStyle} to update custom style
     * according to the latest layout
     */
    rendition?.spread(typography.spread ?? RenditionSpread.Auto)
  }, [typography.spread, rendition])

  useEffect(() => applyCustomStyle(), [applyCustomStyle])

  useEffect(() => {
    if (eink) {
      rendition?.themes.override('color', '#1c1b19', true)
      return
    }
    if (dark === undefined) return
    // set `!important` when in dark mode
    rendition?.themes.override('color', dark ? '#bfc8ca' : '#3f484a', dark)
  }, [rendition, dark, eink])

  const [src, setSrc] = useState<string>()

  useEffect(() => {
    if (src) {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement?.blur()
    }
  }, [src])

  const { setDragEvent } = useDndContext()

  // `dragenter` not fired in iframe when the count of times is even, so use `dragover`
  useEventListener(iframe, 'dragover', (e: any) => {
    console.log('drag enter in iframe')
    setDragEvent(e)
  })

  useEventListener(iframe, 'mousedown', onMouseDown)

  useEventListener(iframe, 'click', (e) => {
    // https://developer.chrome.com/blog/tap-to-search
    e.preventDefault()

    for (const el of e.composedPath() as any) {
      // `instanceof` may not work in iframe
      if (el.tagName === 'A' && el.href) {
        tab.showPrevLocation()
        return
      }
      if (
        mobile === false &&
        el.tagName === 'IMG' &&
        el.src.startsWith('blob:')
      ) {
        setSrc(el.src)
        return
      }
    }

    if (isTouchScreen && container) {
      if (getClickedAnnotation()) {
        setClickedAnnotation(false)
        return
      }

      const w = container.clientWidth
      const x = e.clientX % w
      const threshold = 0.3
      const side = w * threshold

      if (x < side) {
        tab.prev()
      } else if (w - x < side) {
        tab.next()
      } else if (mobile) {
        setNavbar((a) => !a)
      }
    }
  })

  useEventListener(iframe, 'wheel', (e) => {
    if (e.deltaY < 0) {
      tab.prev()
    } else {
      tab.next()
    }
  })

  useEventListener(iframe, 'keydown', handleKeyDown(tab))

  // Rescue Ctrl+C / Cmd+C when focus is in the parent shell (e.g. after
  // dragging outside the iframe, hovering margins, or opening a popup) while
  // the highlighted selection still lives inside the ePub iframe.
  useEffect(() => {
    const getActiveEpubSelectedText = (): string => {
      const views = tab.rendition?.manager?.views?._views ?? []
      for (const v of views) {
        const s = v?.window?.getSelection?.()
        if (hasSelection(s)) {
          const t = s.toString().trim()
          if (t) return t
        }
      }
      const fallbackSel = tab.iframe?.getSelection?.()
      if (hasSelection(fallbackSel)) {
        return fallbackSel.toString().trim()
      }
      return ''
    }

    const onParentKeyDown = (e: KeyboardEvent) => {
      if (reader.showingHome || reader.focusedBookTab !== tab) return
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.shiftKey ||
        (e.code !== 'KeyC' && e.key.toLowerCase() !== 'c')
      ) {
        return
      }
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      // If user selected text inside the parent UI (e.g. TranslatePopup, BookChat,
      // Dictionary), let native copy handle that selection instead.
      const parentSel = window.getSelection()
      if (hasSelection(parentSel) && parentSel.toString().trim()) return

      const epubText = getActiveEpubSelectedText()
      if (!epubText) return
      e.preventDefault()
      void copy(epubText)
    }

    window.addEventListener('keydown', onParentKeyDown)
    return () => window.removeEventListener('keydown', onParentKeyDown)
  }, [tab])

  useEventListener(iframe, 'touchstart', (e) => {
    const x0 = e.targetTouches[0]?.clientX ?? 0
    const y0 = e.targetTouches[0]?.clientY ?? 0
    const t0 = Date.now()

    if (!iframe) return

    // When selecting text with long tap, `touchend` is not fired,
    // so instead of use `addEventlistener`, we should use `on*`
    // to remove the previous listener.
    iframe.ontouchend = function handleTouchEnd(e: TouchEvent) {
      iframe.ontouchend = undefined
      const selection = iframe.getSelection()
      if (hasSelection(selection)) return

      const x1 = e.changedTouches[0]?.clientX ?? 0
      const y1 = e.changedTouches[0]?.clientY ?? 0
      const t1 = Date.now()

      const deltaX = x1 - x0
      const deltaY = y1 - y0
      const deltaT = t1 - t0

      const absX = Math.abs(deltaX)
      const absY = Math.abs(deltaY)

      if (absX < 10) return

      if (absY / absX > 2) {
        if (deltaT > 100 || absX < 30) {
          return
        }
      }

      if (deltaX > 0) {
        tab.prev()
      }

      if (deltaX < 0) {
        tab.next()
      }
    }
  })

  useDisablePinchZooming(iframe)

  const tReader = useTranslation('reader')
  const [pendingChatPrompt, setPendingChatPrompt] =
    useState<PendingChatPrompt | null>(null)
  const handleAskBook = useCallback((quote: string) => {
    setPendingChatPrompt({ id: Date.now(), text: quote })
  }, [])
  const handleConsumeChatPrompt = useCallback(() => {
    setPendingChatPrompt(null)
  }, [])

  return (
    <div className={clsx('flex h-full flex-col', mobile && 'py-[3vw]')}>
      <PhotoSlider
        images={[{ src, key: 0 }]}
        visible={!!src}
        onClose={() => setSrc(undefined)}
        maskOpacity={0.6}
        bannerVisible={false}
      />
      <ReaderPaneHeader tab={tab} />
      <div
        ref={ref}
        className={clsx('group/pane relative flex-1', isTouchScreen || 'h-0')}
        // `color-scheme: dark` will make iframe background white
        style={{ colorScheme: 'auto' }}
      >
        <div
          className={clsx(
            'absolute inset-0',
            // do not cover `sash`
            'z-20',
            rendered && 'hidden',
            background,
          )}
        />
        {mobile === false && (
          <>
            <button
              type="button"
              title={tReader('prev_page')}
              aria-label={tReader('prev_page')}
              onClick={() => tab.prev()}
              className="bg-surface/90 text-on-surface-variant hover:bg-surface hover:text-on-surface border-outline-variant/50 shadow-1 absolute left-2 top-1/2 z-10 flex h-10 w-8 -translate-y-1/2 items-center justify-center rounded-full border opacity-0 backdrop-blur-sm transition-all duration-200 hover:!opacity-100 group-hover/pane:opacity-50"
            >
              <MdChevronLeft size={22} />
            </button>
            <button
              type="button"
              title={tReader('next_page')}
              aria-label={tReader('next_page')}
              onClick={() => tab.next()}
              className="bg-surface/90 text-on-surface-variant hover:bg-surface hover:text-on-surface border-outline-variant/50 shadow-1 absolute right-2 top-1/2 z-10 flex h-10 w-8 -translate-y-1/2 items-center justify-center rounded-full border opacity-0 backdrop-blur-sm transition-all duration-200 hover:!opacity-100 group-hover/pane:opacity-50"
            >
              <MdChevronRight size={22} />
            </button>
          </>
        )}
        <TextSelectionMenu tab={tab} onAskBook={handleAskBook} />
        <Annotations tab={tab} />
        <AIAssistant
          tab={tab}
          pendingChatPrompt={pendingChatPrompt}
          onConsumeChatPrompt={handleConsumeChatPrompt}
        />
      </div>
      <ReaderPaneFooter tab={tab} />
    </div>
  )
}

interface ReaderPaneHeaderProps {
  tab: BookTab
}
const ReaderPaneHeader: React.FC<ReaderPaneHeaderProps> = ({ tab }) => {
  const { location } = useSnapshot(tab)
  const { eink, toggleEink } = useEink()
  const tReader = useTranslation('reader')
  const navPath = tab.getNavPath()

  useEffect(() => {
    navPath.forEach((i) => (i.expanded = true))
  }, [navPath])

  return (
    <Bar className="border-outline-variant/30 border-b">
      <div className="scroll-h flex items-center gap-0.5">
        {navPath.length > 0 ? (
          navPath.map((item, i) => (
            <button
              key={item.id ?? i}
              type="button"
              onClick={() => {
                if (item.href) tab.display(item.href)
              }}
              className={clsx(
                'hover:text-on-surface flex shrink-0 items-center transition-colors',
                i === navPath.length - 1 &&
                  'text-on-surface-variant font-medium',
              )}
            >
              <span className="max-w-[220px] truncate">
                {item.label.trim()}
              </span>
              {i !== navPath.length - 1 && (
                <MdChevronRight size={16} className="text-outline/60 mx-0.5" />
              )}
            </button>
          ))
        ) : (
          <span className="truncate opacity-80">
            {tab.title.replace(/\.epub$/i, '')}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          title={tReader('eink_mode')}
          aria-label={tReader('eink_mode')}
          onClick={toggleEink}
          className={clsx(
            'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors',
            eink
              ? 'bg-primary text-on-primary font-medium'
              : 'text-outline hover:bg-on-surface/5 hover:text-on-surface',
          )}
        >
          <MdFilterBAndW size={14} />
        </button>
        {location && (
          <div className="text-outline font-mono text-[11px] tabular-nums">
            {location.start.displayed.page} / {location.start.displayed.total}
          </div>
        )}
      </div>
    </Bar>
  )
}

interface FooterProps {
  tab: BookTab
}
const ReaderPaneFooter: React.FC<FooterProps> = ({ tab }) => {
  const { locationToReturn, book } = useSnapshot(tab)
  const t = useTranslation('reader')
  const percent = Math.max(0, Math.min(100, (book.percentage ?? 0) * 100))

  return (
    <div className="border-outline-variant/30 relative border-t">
      <div className="bg-surface-variant/60 h-[2px] w-full overflow-hidden">
        <div
          className="bg-primary/80 h-full transition-all duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
      <Bar>
        {locationToReturn ? (
          <div className="flex w-full items-center justify-between gap-2">
            <button
              type="button"
              className="text-primary hover:bg-primary/10 inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors"
              onClick={() => {
                tab.hidePrevLocation()
                tab.display(locationToReturn.end.cfi, false)
              }}
            >
              <MdUndo size={14} />
              {t('return_prev')}
            </button>
            <button
              type="button"
              className="text-outline hover:text-on-surface rounded-md px-2 py-0.5 transition-colors"
              onClick={() => {
                tab.hidePrevLocation()
              }}
            >
              {t('stay')}
            </button>
          </div>
        ) : (
          <>
            <div className="truncate opacity-75">
              {tab.title.replace(/\.epub$/i, '')}
            </div>
            <div className="shrink-0 font-mono text-[11px] tabular-nums">
              {percent.toFixed(0)}%
            </div>
          </>
        )}
      </Bar>
    </div>
  )
}

interface LineProps extends ComponentProps<'div'> {}
const Bar: React.FC<LineProps> = ({ className, ...props }) => {
  return (
    <div
      className={clsx(
        'typescale-body-small text-outline flex h-7 items-center justify-between gap-3 px-[4vw] sm:px-4',
        className,
      )}
      {...props}
    />
  )
}
