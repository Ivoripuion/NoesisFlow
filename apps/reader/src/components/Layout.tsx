import { Overlay } from '@literal-ui/core'
import clsx from 'clsx'
import dynamic from 'next/dynamic'
import { ComponentProps, useEffect, useMemo, useState } from 'react'
import { IconType } from 'react-icons'
import {
  MdAutoStories,
  MdClose,
  MdDarkMode,
  MdFilterBAndW,
  MdFormatUnderlined,
  MdFullscreen,
  MdFullscreenExit,
  MdHome,
  MdLibraryBooks,
  MdLightMode,
  MdMenuBook,
  MdOutlineImage,
  MdPalette,
  MdPictureAsPdf,
  MdSearch,
  MdSmartToy,
  MdTimeline,
  MdToc,
  MdWebAsset,
} from 'react-icons/md'
import {
  RiBookLine,
  RiFontSize,
  RiHome6Line,
  RiSettings5Line,
} from 'react-icons/ri'
import { useRecoilState } from 'recoil'
import { useSnapshot } from 'valtio'

import {
  Action,
  Env,
  useAction,
  useBackground,
  useColorScheme,
  useEink,
  useMobile,
  useTranslation,
} from '../hooks'
import { BookTab, PdfTab, reader, useReaderSnapshot } from '../models'
import { navbarState } from '../state'
import { prewarmFlowWasm } from '../utils/flowWasm'

import { CommandPalette } from './CommandPalette'
import { SplitView, useSplitViewItem } from './base'

// Panels are loaded only when their sidebar drawer is opened.
const Settings = dynamic(() => import('./pages/settings'), {
  ssr: false,
}) as React.FC
Settings.displayName = 'settings'
const DictionaryView = dynamic(() => import('./viewlets/DictionaryView'), {
  ssr: false,
})
const KBView = dynamic(() => import('./viewlets/KBView'), { ssr: false })
const AIView = dynamic(() => import('./viewlets/AIView'), { ssr: false })
const AnnotationView = dynamic(() => import('./viewlets/AnnotationView'), {
  ssr: false,
})
const ImageView = dynamic(() => import('./viewlets/ImageView'), { ssr: false })
const SearchView = dynamic(() => import('./viewlets/SearchView'), {
  ssr: false,
})
const ThemeView = dynamic(() => import('./viewlets/ThemeView'), { ssr: false })
const TimelineView = dynamic(() => import('./viewlets/TimelineView'), {
  ssr: false,
})
const TocView = dynamic(() => import('./viewlets/TocView'), { ssr: false })
const TypographyView = dynamic(() => import('./viewlets/TypographyView'), {
  ssr: false,
})

interface IViewAction {
  name: Action
  title: string
  Icon: IconType
  View: React.ComponentType<any>
  env: number
  /** True for panels that require an active open book/PDF */
  readerOnly?: boolean
}

const viewActions: IViewAction[] = [
  {
    name: 'toc',
    title: 'toc',
    Icon: MdToc,
    View: TocView,
    env: Env.Desktop | Env.Mobile,
    readerOnly: true,
  },
  {
    name: 'search',
    title: 'search',
    Icon: MdSearch,
    View: SearchView,
    env: Env.Desktop | Env.Mobile,
    readerOnly: true,
  },
  {
    name: 'annotation',
    title: 'annotation',
    Icon: MdFormatUnderlined,
    View: AnnotationView,
    env: Env.Desktop | Env.Mobile,
    readerOnly: true,
  },
  {
    name: 'image',
    title: 'image',
    Icon: MdOutlineImage,
    View: ImageView,
    env: Env.Desktop,
    readerOnly: true,
  },
  {
    name: 'timeline',
    title: 'timeline',
    Icon: MdTimeline,
    View: TimelineView,
    env: Env.Desktop,
    readerOnly: true,
  },
  {
    name: 'typography',
    title: 'typography',
    Icon: RiFontSize,
    View: TypographyView,
    env: Env.Desktop | Env.Mobile,
    readerOnly: true,
  },
  {
    name: 'dictionary',
    title: 'dictionary',
    Icon: MdMenuBook,
    View: DictionaryView,
    env: Env.Desktop | Env.Mobile,
  },
  {
    name: 'kb',
    title: 'kb',
    Icon: MdLibraryBooks,
    View: KBView,
    env: Env.Desktop | Env.Mobile,
  },
  {
    name: 'ai',
    title: 'ai',
    Icon: MdSmartToy,
    View: AIView,
    env: Env.Desktop | Env.Mobile,
  },
  {
    name: 'theme',
    title: 'theme',
    Icon: MdPalette,
    View: ThemeView,
    env: Env.Desktop | Env.Mobile,
  },
]

const READER_ONLY_ACTIONS = new Set<Action>(
  viewActions.filter((a) => a.readerOnly).map((a) => a.name),
)

export const Layout: React.FC = ({ children }) => {
  useColorScheme()
  useEink()

  const { showingHome, zenMode, groups } = useReaderSnapshot()
  const [action, setAction] = useAction()
  const [paletteOpen, setPaletteOpen] = useState(false)

  // Pre-warm SIMD128 WASM binary immediately on app boot (0ms cold-start for Dict/KB/PDF)
  useEffect(() => {
    prewarmFlowWasm()
  }, [])

  // Clean up any stale production service worker in development
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return
    }
    void navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        registrations.forEach((registration) => {
          void registration.unregister()
        })
      })
      .catch(() => undefined)
    if (typeof caches !== 'undefined') {
      void caches
        .keys()
        .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
        .catch(() => undefined)
    }
  }, [])

  // Never show dead empty book-only sidebars on the Home library view
  useEffect(() => {
    if (showingHome && action && READER_ONLY_ACTIONS.has(action)) {
      setAction(undefined)
    }
  }, [showingHome, action, setAction])

  // Refit active ePub/PDF smoothly whenever sidebar opens/closes
  useEffect(() => {
    if (!showingHome && groups.length > 0) {
      const id = requestAnimationFrame(() => reader.resize())
      return () => cancelAnimationFrame(id)
    }
  }, [action, showingHome, groups.length])

  // Global Flagship Keyboard Shortcuts: Ctrl+K (Palette), Alt+H (Home/Resume), Alt+Z (Zen Mode)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
        return
      }
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      if (inInput) return

      if (e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        if (reader.showingHome && reader.groups.length > 0) {
          reader.resumeReading()
        } else {
          reader.showHome()
        }
        return
      }
      if (e.altKey && e.key.toLowerCase() === 'z') {
        if (!reader.showingHome && reader.groups.length > 0) {
          e.preventDefault()
          reader.toggleZenMode()
        }
        return
      }
      if (e.key === 'Escape' && reader.zenMode && !paletteOpen) {
        reader.setZenMode(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [paletteOpen])

  const [ready, setReady] = useState(false)
  const mobile = useMobile()

  useEffect(() => {
    if (mobile === undefined) return
    // Start cleanly with sidebar closed — spacious, atmospheric Library first
    setAction(undefined)
    setReady(true)
  }, [mobile, setAction])

  const showTopBar = mobile === false && !zenMode

  return (
    <div id="layout" className="flex h-full w-full select-none flex-col">
      {showTopBar && (
        <TopWorkspaceBar onOpenPalette={() => setPaletteOpen(true)} />
      )}

      {/* Whisper-subtle floating escape pill when in Zen Focus Mode */}
      {mobile === false && zenMode && <ZenFloatingBar />}

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <SplitView>
          {mobile === true && <NavigationBar />}
          {ready && !zenMode && <SideBar />}
          {ready && <Reader>{children}</Reader>}
        </SplitView>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  )
}

interface TopWorkspaceBarProps {
  onOpenPalette: () => void
}

const TopWorkspaceBar: React.FC<TopWorkspaceBarProps> = ({ onOpenPalette }) => {
  const { groups, focusedIndex, showingHome } = useReaderSnapshot()
  const [action, setAction] = useAction()
  const { dark, setScheme } = useColorScheme()
  const { eink, setEink, toggleEink } = useEink()
  const t = useTranslation()
  const effectiveDark = !eink && Boolean(dark)

  const isReading = !showingHome && groups.length > 0
  const hasOpenTabs = groups.length > 0
  const focusedTab = reader.focusedTab
  const isDocFocused =
    isReading && Boolean(focusedTab?.isBook || focusedTab?.isPdf)

  const readerTools = useMemo(
    () =>
      viewActions.filter(
        (a) => (a.env & Env.Desktop) !== 0 && a.readerOnly === true,
      ),
    [],
  )
  const globalTools = useMemo(
    () =>
      viewActions.filter((a) => (a.env & Env.Desktop) !== 0 && !a.readerOnly),
    [],
  )

  return (
    <header className="bg-surface1 border-outline-variant/40 z-30 flex h-11 shrink-0 items-center justify-between gap-2 border-b px-2.5 sm:px-3.5">
      {/* Left: Permanent 1-Click Home / Library Button + Open Book Tabs */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <button
          type="button"
          onClick={() => reader.showHome()}
          title={`${t('shell.back_to_library')} (Alt+H)`}
          className={clsx(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium transition-all',
            showingHome
              ? 'bg-primary text-on-primary shadow-sm'
              : 'bg-surface border-outline-variant/60 text-on-surface hover:border-primary/60 hover:text-primary border',
          )}
        >
          {showingHome ? <MdAutoStories size={16} /> : <MdHome size={16} />}
          <span className="tracking-tight">
            {showingHome ? 'NoesisFlow' : t('shell.library')}
          </span>
        </button>

        {/* Inline Open Tabs (Non-destructive: switch between Library & open books in 0ms!) */}
        {hasOpenTabs && (
          <>
            <div className="bg-outline-variant/50 mx-0.5 h-4 w-px shrink-0" />
            <div className="scroll-h flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
              {groups.map((group, gIdx) => (
                <TopGroupTabs
                  key={group.id}
                  groupIndex={gIdx}
                  isFocusedGroup={gIdx === focusedIndex}
                  showingHome={showingHome}
                />
              ))}
            </div>
          </>
        )}
      </div>

      {/* Center/Right: Global Command & Dictionary Quick Palette Trigger */}
      <button
        type="button"
        onClick={onOpenPalette}
        title={`${t('shell.palette_trigger')} (Ctrl+K)`}
        className={clsx(
          'bg-surface border-outline-variant/60 text-outline hover:border-primary/50 hover:text-on-surface hidden h-8 items-center gap-2 rounded-xl border px-2.5 text-xs transition-colors lg:inline-flex',
          hasOpenTabs ? 'w-44 xl:w-56' : 'w-64 xl:w-80',
        )}
      >
        <MdSearch size={15} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left text-[11.5px]">
          {t('shell.palette_trigger')}
        </span>
        <kbd className="bg-surface1 border-outline-variant/60 shrink-0 rounded border px-1 py-0.5 font-mono text-[9.5px]">
          Ctrl K
        </kbd>
      </button>

      {/* Right: Contextual Reader Tools + Knowledge/Dictionary Tools + Appearance Controls */}
      <div className="flex shrink-0 items-center gap-0.5">
        {/* Compact search button for medium screens */}
        <TopIconBtn
          title={`${t('shell.palette_trigger')} (Ctrl+K)`}
          Icon={MdSearch}
          onClick={onOpenPalette}
          className="lg:hidden"
        />

        {/* Reading-specific tools appear ONLY when viewing a book/PDF */}
        {isDocFocused && (
          <>
            {readerTools.map(({ name, title, Icon }) => (
              <TopIconBtn
                key={name}
                title={t(`${title}.title`)}
                Icon={Icon}
                active={action === name}
                onClick={() => setAction(action === name ? undefined : name)}
              />
            ))}
            <div className="bg-outline-variant/50 mx-1 h-4 w-px" />
          </>
        )}

        {/* Always-available Scholarly Tools: Dictionary, KB, AI, Theme */}
        {globalTools.map(({ name, title, Icon }) => (
          <TopIconBtn
            key={name}
            title={t(`${title}.title`)}
            Icon={Icon}
            active={action === name}
            onClick={() => setAction(action === name ? undefined : name)}
          />
        ))}

        <div className="bg-outline-variant/50 mx-1 h-4 w-px" />

        {/* 1-Click E-Ink Mode */}
        <button
          type="button"
          title={t('reader.eink_mode')}
          onClick={toggleEink}
          className={clsx(
            'inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] font-medium transition-colors',
            eink
              ? 'bg-primary text-on-primary'
              : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
          )}
        >
          <MdFilterBAndW size={16} />
          <span className="hidden xl:inline">{t('shell.eink_short')}</span>
        </button>

        {/* 1-Click Dark / Light Toggle (automatically exits E-Ink when entering Dark) */}
        <TopIconBtn
          title={
            effectiveDark
              ? t('settings.color_scheme.light')
              : t('settings.color_scheme.dark')
          }
          Icon={effectiveDark ? MdLightMode : MdDarkMode}
          active={effectiveDark}
          onClick={() => {
            if (eink) {
              setEink(false)
              setScheme('dark')
            } else {
              setScheme(dark ? 'light' : 'dark')
            }
          }}
        />

        {/* 1-Click Zen Focus Mode (when reading) */}
        {isReading && (
          <TopIconBtn
            title={`${t('shell.zen_mode')} (Alt+Z)`}
            Icon={MdFullscreen}
            onClick={() => reader.toggleZenMode()}
          />
        )}

        {/* Settings */}
        <TopIconBtn
          title={t('settings.title')}
          Icon={RiSettings5Line}
          active={
            !showingHome &&
            focusedTab?.isPage &&
            focusedTab.title === 'settings'
          }
          onClick={() => reader.addTab(Settings as React.FC)}
        />
      </div>
    </header>
  )
}

interface TopGroupTabsProps {
  groupIndex: number
  isFocusedGroup: boolean
  showingHome: boolean
}

const TopGroupTabs: React.FC<TopGroupTabsProps> = ({
  groupIndex,
  isFocusedGroup,
  showingHome,
}) => {
  const group = reader.groups[groupIndex]
  const { tabs, selectedIndex } = useSnapshot(group!)
  const t = useTranslation()

  return (
    <>
      {tabs.map((tab, tIdx) => {
        const active = !showingHome && isFocusedGroup && tIdx === selectedIndex
        const rawTitle =
          tab.isBook || tab.isPdf ? tab.title : t(`${tab.title}.title`)
        const displayTitle = rawTitle.replace(/\.(epub|pdf)$/i, '')
        const Icon =
          tab instanceof BookTab
            ? RiBookLine
            : tab instanceof PdfTab
            ? MdPictureAsPdf
            : MdWebAsset

        return (
          <div
            key={tab.id}
            role="tab"
            tabIndex={0}
            title={rawTitle}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', `${groupIndex},${tIdx}`)
            }}
            onClick={() => reader.selectTab(groupIndex, tIdx)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                reader.selectTab(groupIndex, tIdx)
              }
            }}
            className={clsx(
              'group inline-flex h-8 max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 pr-1.5 text-xs transition-all',
              active
                ? 'bg-surface border-outline-variant/70 text-on-surface font-medium shadow-sm'
                : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface border-transparent',
            )}
          >
            <Icon
              size={14}
              className={clsx(
                'shrink-0',
                active ? 'text-primary' : 'text-outline',
              )}
            />
            <span className="truncate">{displayTitle}</span>
            <button
              type="button"
              title={t('action.close')}
              aria-label={t('action.close')}
              onClick={(e) => {
                e.stopPropagation()
                reader.removeTab(tIdx, groupIndex)
              }}
              className={clsx(
                'text-outline hover:bg-on-surface/10 hover:text-on-surface rounded-md p-0.5 transition-opacity',
                active
                  ? 'opacity-70 hover:opacity-100'
                  : 'opacity-0 group-hover:opacity-100',
              )}
            >
              <MdClose size={13} />
            </button>
          </div>
        )
      })}
    </>
  )
}

const ZenFloatingBar: React.FC = () => {
  const t = useTranslation()
  const { eink, toggleEink } = useEink()

  return (
    <div className="group/zen fixed inset-x-0 top-0 z-50 flex h-8 justify-center">
      <div className="bg-surface/95 border-outline-variant/70 shadow-2 mt-2 flex -translate-y-12 items-center gap-1 rounded-full border px-2 py-1 opacity-0 backdrop-blur-md transition-all duration-200 group-hover/zen:translate-y-0 group-hover/zen:opacity-100">
        <button
          type="button"
          onClick={() => reader.showHome()}
          className="text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium"
        >
          <MdHome size={14} />
          <span>{t('shell.library')}</span>
        </button>
        <div className="bg-outline-variant/50 h-3.5 w-px" />
        <button
          type="button"
          onClick={toggleEink}
          className={clsx(
            'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium',
            eink
              ? 'bg-primary text-on-primary'
              : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
          )}
        >
          <MdFilterBAndW size={14} />
          <span>{t('shell.eink_short')}</span>
        </button>
        <div className="bg-outline-variant/50 h-3.5 w-px" />
        <button
          type="button"
          onClick={() => reader.setZenMode(false)}
          className="text-primary hover:bg-primary/10 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium"
        >
          <MdFullscreenExit size={14} />
          <span>{t('shell.exit_zen')}</span>
        </button>
      </div>
    </div>
  )
}

interface TopIconBtnProps extends ComponentProps<'button'> {
  Icon: IconType
  active?: boolean
}

const TopIconBtn: React.FC<TopIconBtnProps> = ({
  Icon,
  active,
  className,
  ...props
}) => {
  return (
    <button
      type="button"
      className={clsx(
        'inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors',
        active
          ? 'bg-primary-container text-on-primary-container'
          : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
        className,
      )}
      {...props}
    >
      <Icon size={18} />
    </button>
  )
}

function NavigationBar() {
  const r = useReaderSnapshot()
  const readMode =
    !r.showingHome && Boolean(r.focusedTab?.isBook || r.focusedTab?.isPdf)
  const [visible, setVisible] = useRecoilState(navbarState)
  const [action, setAction] = useAction()
  const t = useTranslation()

  const mobileActions = viewActions.filter(
    (a) => (a.env & Env.Mobile) !== 0 && (readMode || !a.readerOnly),
  )

  return (
    <>
      {visible && (
        <Overlay
          className="!bg-transparent"
          onClick={() => setVisible(false)}
        />
      )}
      <div className="NavigationBar bg-surface border-outline-variant/50 fixed inset-x-0 bottom-0 z-20 border-t">
        <ul
          className={clsx(
            'flex items-center justify-around gap-0.5 px-1 py-1',
            readMode && !visible && 'hidden',
          )}
        >
          <li>
            <button
              type="button"
              title={t('home.title')}
              onClick={() => {
                setAction(undefined)
                reader.showHome()
              }}
              className={clsx(
                'flex h-10 w-10 items-center justify-center rounded-xl',
                r.showingHome
                  ? 'bg-primary-container text-on-primary-container'
                  : 'text-outline',
              )}
            >
              <RiHome6Line size={20} />
            </button>
          </li>
          {mobileActions.slice(0, 5).map(({ name, title, Icon }) => {
            const active = action === name
            return (
              <li key={name}>
                <button
                  type="button"
                  title={t(`${title}.title`)}
                  onClick={() => setAction(active ? undefined : name)}
                  className={clsx(
                    'flex h-10 w-10 items-center justify-center rounded-xl',
                    active
                      ? 'bg-primary-container text-on-primary-container'
                      : 'text-outline',
                  )}
                >
                  <Icon size={20} />
                </button>
              </li>
            )
          })}
          <li>
            <button
              type="button"
              title={t('settings.title')}
              onClick={() => reader.addTab(Settings as React.FC)}
              className="text-outline flex h-10 w-10 items-center justify-center rounded-xl"
            >
              <RiSettings5Line size={20} />
            </button>
          </li>
        </ul>
      </div>
    </>
  )
}

const SideBar: React.FC = () => {
  const [action, setAction] = useAction()
  const mobile = useMobile()
  const t = useTranslation()

  const { size } = useSplitViewItem(SideBar, {
    preferredSize: 312,
    minSize: 240,
    visible: !!action,
  })

  return (
    <>
      {action && mobile && <Overlay onClick={() => setAction(undefined)} />}
      <div
        className={clsx(
          'SideBar bg-surface border-outline-variant/40 relative flex flex-col border-r',
          !action && '!hidden',
          mobile
            ? 'shadow-3 absolute inset-y-0 right-0 z-20 border-l border-r-0'
            : '',
        )}
        style={{ width: mobile ? '84%' : size }}
      >
        {/* Clean Top-Right Drawer Close Button */}
        {action && (
          <button
            type="button"
            onClick={() => setAction(undefined)}
            title={t('action.close')}
            aria-label={t('action.close')}
            className="text-outline hover:bg-on-surface/5 hover:text-on-surface absolute right-2.5 top-2 z-20 flex h-7 w-7 items-center justify-center rounded-lg transition-colors"
          >
            <MdClose size={16} />
          </button>
        )}
        {viewActions.map(({ name, title, View }) =>
          name === action ? (
            <View
              key={name}
              name={t(`${name}.title`)}
              title={t(`${title}.title`)}
            />
          ) : null,
        )}
      </div>
    </>
  )
}

interface ReaderProps extends ComponentProps<'div'> {}
const Reader: React.FC = ({ className, ...props }: ReaderProps) => {
  useSplitViewItem(Reader)
  const [bg] = useBackground()

  const r = useReaderSnapshot()
  const readMode =
    !r.showingHome && Boolean(r.focusedTab?.isBook || r.focusedTab?.isPdf)

  return (
    <div
      className={clsx(
        'Reader flex-1 overflow-hidden',
        readMode || 'mb-12 sm:mb-0',
        bg,
        className,
      )}
      {...props}
    />
  )
}
