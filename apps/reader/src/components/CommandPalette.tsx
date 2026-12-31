import clsx from 'clsx'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { IconType } from 'react-icons'
import {
  MdAutoStories,
  MdClose,
  MdDarkMode,
  MdFilterBAndW,
  MdFullscreen,
  MdHome,
  MdLibraryBooks,
  MdLightMode,
  MdMenuBook,
  MdPictureAsPdf,
  MdSearch,
  MdSettings,
  MdSmartToy,
  MdToc,
} from 'react-icons/md'
import { RiBook2Line } from 'react-icons/ri'

import {
  useColorScheme,
  useDictionaryJump,
  useEink,
  useLibrary,
  useSetAction,
  useTranslation,
} from '../hooks'
import { reader, useReaderSnapshot } from '../models'
import {
  ALL_PRESET_DICT_IDS,
  formatEntryTermsLine,
  loadPresetDictionaries,
  PresetDictionaryIndex,
  searchInIndexes,
} from '../utils/presetDicts'

import * as pages from './pages'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
}

interface PaletteItem {
  id: string
  group: 'books' | 'dictionary' | 'actions'
  title: string
  subtitle?: string
  badge?: string
  Icon: IconType
  run: () => void
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
}) => {
  const books = useLibrary()
  const { groups, showingHome, zenMode } = useReaderSnapshot()
  const { dark, setScheme } = useColorScheme()
  const { eink, setEink, toggleEink } = useEink()
  const effectiveDark = !eink && Boolean(dark)
  const setAction = useSetAction()
  const [, setDictionaryJump] = useDictionaryJump()
  const t = useTranslation()

  const [query, setQuery] = useState('')
  const [deferredQuery, setDeferredQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [dictIndexes, setDictIndexes] = useState<PresetDictionaryIndex[]>([])
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!query.trim()) {
      setDeferredQuery('')
      return
    }
    const id = window.setTimeout(() => setDeferredQuery(query), 60)
    return () => window.clearTimeout(id)
  }, [query])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setSelectedIndex(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20)
    loadPresetDictionaries(ALL_PRESET_DICT_IDS)
      .then((idxs) => setDictIndexes(idxs))
      .catch(() => undefined)
    return () => window.clearTimeout(timer)
  }, [open])

  const items = useMemo<PaletteItem[]>(() => {
    const q = deferredQuery.trim().toLowerCase()
    const list: PaletteItem[] = []

    // 1. Matching Books from Library
    const sortedBooks = [...(books ?? [])].sort(
      (a, b) =>
        (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0),
    )
    const matchedBooks = q
      ? sortedBooks.filter((b) => {
          const name = b.name.toLowerCase()
          const creator = (b.metadata?.creator ?? '').toLowerCase()
          return name.includes(q) || creator.includes(q)
        })
      : sortedBooks.slice(0, 5)

    for (const book of matchedBooks.slice(0, 6)) {
      const isPdf =
        book.type === 'pdf' || book.name.toLowerCase().endsWith('.pdf')
      const pct =
        book.percentage !== undefined
          ? `${Math.round(book.percentage * 100)}%`
          : undefined
      list.push({
        id: `book:${book.id}`,
        group: 'books',
        title: book.name.replace(/\.(epub|pdf)$/i, ''),
        subtitle: book.metadata?.creator || (isPdf ? 'PDF' : 'EPUB'),
        badge: pct,
        Icon: isPdf ? MdPictureAsPdf : RiBook2Line,
        run: () => {
          reader.addTab(book)
          onClose()
        },
      })
    }

    // 2. Instant Preset Dictionary Hits (2,972 Lacanian & Western Philosophy entries)
    if (q.length >= 1 && dictIndexes.length > 0) {
      const dictHits = searchInIndexes(
        dictIndexes,
        deferredQuery.trim(),
        undefined,
        6,
      )
      for (const { entry } of dictHits) {
        list.push({
          id: `dict:${entry.uid}`,
          group: 'dictionary',
          title: entry.zh,
          subtitle: formatEntryTermsLine(entry) || entry.summary,
          badge: entry.dictShortTitle,
          Icon: MdMenuBook,
          run: () => {
            setDictionaryJump({ dictId: entry.dictId, entryId: entry.id })
            setAction('dictionary')
            onClose()
          },
        })
      }
    }

    // 3. Quick Workspace Actions
    const actions: PaletteItem[] = []
    if (!showingHome) {
      actions.push({
        id: 'act:home',
        group: 'actions',
        title: t('shell.back_to_library'),
        subtitle: t('shell.back_to_library_hint'),
        badge: 'Alt+H',
        Icon: MdHome,
        run: () => {
          reader.showHome()
          onClose()
        },
      })
    } else if (groups.length > 0) {
      actions.push({
        id: 'act:resume',
        group: 'actions',
        title: t('shell.resume_reading'),
        subtitle: reader.focusedTab?.title,
        Icon: MdAutoStories,
        run: () => {
          reader.resumeReading()
          onClose()
        },
      })
    }

    if (!showingHome && groups.length > 0) {
      actions.push({
        id: 'act:zen',
        group: 'actions',
        title: zenMode ? t('shell.exit_zen') : t('shell.zen_mode'),
        badge: 'Alt+Z',
        Icon: MdFullscreen,
        run: () => {
          reader.toggleZenMode()
          onClose()
        },
      })
      actions.push({
        id: 'act:toc',
        group: 'actions',
        title: t('toc.title'),
        Icon: MdToc,
        run: () => {
          setAction('toc')
          onClose()
        },
      })
    }

    actions.push(
      {
        id: 'act:eink',
        group: 'actions',
        title: t('reader.eink_mode'),
        badge: eink ? 'ON' : 'OFF',
        Icon: MdFilterBAndW,
        run: () => {
          toggleEink()
          onClose()
        },
      },
      {
        id: 'act:theme-toggle',
        group: 'actions',
        title: effectiveDark
          ? t('settings.color_scheme.light')
          : t('settings.color_scheme.dark'),
        Icon: effectiveDark ? MdLightMode : MdDarkMode,
        run: () => {
          if (eink) {
            setEink(false)
            setScheme('dark')
          } else {
            setScheme(dark ? 'light' : 'dark')
          }
          onClose()
        },
      },
      {
        id: 'act:dict',
        group: 'actions',
        title: t('dictionary.title'),
        subtitle: t('dictionary.all_presets_author'),
        badge: '2,972',
        Icon: MdMenuBook,
        run: () => {
          setDictionaryJump({ dictId: 'all' })
          setAction('dictionary')
          onClose()
        },
      },
      {
        id: 'act:kb',
        group: 'actions',
        title: t('kb.title'),
        Icon: MdLibraryBooks,
        run: () => {
          setAction('kb')
          onClose()
        },
      },
      {
        id: 'act:ai',
        group: 'actions',
        title: t('ai.title'),
        Icon: MdSmartToy,
        run: () => {
          setAction('ai')
          onClose()
        },
      },
      {
        id: 'act:settings',
        group: 'actions',
        title: t('settings.title'),
        Icon: MdSettings,
        run: () => {
          reader.addTab(pages.Settings as React.FC)
          onClose()
        },
      },
    )

    const matchedActions = q
      ? actions.filter(
          (a) =>
            a.title.toLowerCase().includes(q) ||
            (a.subtitle ?? '').toLowerCase().includes(q),
        )
      : actions

    list.push(...matchedActions)
    return list
  }, [
    books,
    dark,
    dictIndexes,
    effectiveDark,
    eink,
    groups.length,
    onClose,
    deferredQuery,
    setAction,
    setDictionaryJump,
    setEink,
    setScheme,
    showingHome,
    t,
    toggleEink,
    zenMode,
  ])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query, items.length])

  if (!open) return null

  const safeIndex = Math.min(selectedIndex, Math.max(0, items.length - 1))

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((i) => (items.length ? (i + 1) % items.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((i) =>
        items.length ? (i - 1 + items.length) % items.length : 0,
      )
    } else if (e.key === 'Enter') {
      e.preventDefault()
      items[safeIndex]?.run()
    }
  }

  const groupLabels: Record<PaletteItem['group'], string> = {
    books: t('shell.palette_books'),
    dictionary: t('shell.palette_dictionary'),
    actions: t('shell.palette_actions'),
  }

  // Group items while preserving flat index for keyboard selection
  const renderedGroups: Array<{
    group: PaletteItem['group']
    entries: Array<{ item: PaletteItem; flatIndex: number }>
  }> = []
  items.forEach((item, flatIndex) => {
    let bucket = renderedGroups.find((g) => g.group === item.group)
    if (!bucket) {
      bucket = { group: item.group, entries: [] }
      renderedGroups.push(bucket)
    }
    bucket.entries.push({ item, flatIndex })
  })

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/40 px-4 pt-[12vh] backdrop-blur-sm"
      onMouseDown={onClose}
    >
      <div
        className="bg-surface border-outline-variant/70 shadow-4 flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* Search Header */}
        <div className="border-outline-variant/40 flex items-center gap-2.5 border-b px-4 py-3">
          <MdSearch size={20} className="text-primary shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('shell.palette_placeholder')}
            className="typescale-body-large text-on-surface placeholder:text-outline/70 min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-outline hover:text-on-surface rounded p-0.5"
            >
              <MdClose size={16} />
            </button>
          )}
          <kbd className="bg-surface1 border-outline-variant/60 text-outline hidden rounded border px-1.5 py-0.5 font-mono text-[10px] sm:inline">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="scroll flex-1 overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="text-outline py-10 text-center text-xs">
              {t('home.no_results')}
            </div>
          ) : (
            <div className="space-y-3">
              {renderedGroups.map(({ group, entries }) => (
                <div key={group}>
                  <div className="text-outline px-2.5 pb-1 text-[11px] font-medium">
                    {groupLabels[group]}
                  </div>
                  <div className="space-y-0.5">
                    {entries.map(({ item, flatIndex }) => {
                      const active = flatIndex === safeIndex
                      const Icon = item.Icon
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setSelectedIndex(flatIndex)}
                          onClick={item.run}
                          className={clsx(
                            'flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors',
                            active
                              ? 'bg-primary-container/70 text-on-primary-container'
                              : 'text-on-surface hover:bg-on-surface/5',
                          )}
                        >
                          <Icon
                            size={18}
                            className={clsx(
                              'shrink-0',
                              active ? 'text-primary' : 'text-outline',
                            )}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium">
                              {item.title}
                            </div>
                            {item.subtitle && (
                              <div className="text-outline truncate text-[11px]">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                          {item.badge && (
                            <span className="bg-surface1 border-outline-variant/50 text-on-surface-variant shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px]">
                              {item.badge}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer Hint */}
        <div className="border-outline-variant/40 bg-surface1 text-outline flex items-center justify-between border-t px-4 py-2 text-[11px]">
          <span>{t('shell.palette_hint')}</span>
          <span className="font-mono text-[10px]">↑↓ · Enter · Esc</span>
        </div>
      </div>
    </div>
  )
}
