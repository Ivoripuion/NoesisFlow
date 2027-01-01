import clsx from 'clsx'
import { useLiveQuery } from 'dexie-react-hooks'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  MdArrowBack,
  MdArrowForward,
  MdBookmark,
  MdCheck,
  MdClear,
  MdContentCopy,
  MdDeleteOutline,
  MdDescription,
  MdMenuBook,
  MdSchool,
  MdSearch,
  MdStar,
  MdStarBorder,
  MdUploadFile,
} from 'react-icons/md'

import { db, VocabRecord } from '@flow/reader/db'
import {
  useDictionaryJump,
  useSetAction,
  useTranslation,
} from '@flow/reader/hooks'
import { reader } from '@flow/reader/models'
import { copy } from '@flow/reader/utils'
import {
  deleteCustomDictionary,
  importCustomDictionaryFiles,
} from '@flow/reader/utils/customDicts'
import {
  buildVocabAnkiTsv,
  buildVocabObsidianMarkdown,
  deleteVocabItem,
  downloadTextFile,
  isVocabSaved,
  saveVocabItem,
} from '@flow/reader/utils/exportNotes'
import {
  ALL_PRESET_DICT_IDS,
  DictEntry,
  DictionaryId,
  formatEntryTermsLine,
  loadPresetDictionaries,
  normalizeDictKey,
  PRESET_DICTIONARIES,
  PresetDictionaryIndex,
  searchInIndexes,
  subscribeCustomDictChanges,
} from '@flow/reader/utils/presetDicts'

import { Pane, PaneView, PaneViewProps } from '../base'

const CROSS_REF_REGEX = /([（([［]\s*[A-Z][A-Z\s,'’-]{2,40}\s*[）)\]］])/g

const OCR_REF_ALIASES: Record<string, string> = {
  algrebra: 'algebra',
  extlmacy: 'extimacy',
  signiher: 'signifier',
  signifler: 'signifier',
  'object petit a': 'objet petit a',
  'objet a': 'objet petit a',
}

const EMPTY_VOCAB: VocabRecord[] = []

type ScopeFilter = 'all' | 'vocab' | DictionaryId
type LangViewMode = 'zh' | 'bilingual' | 'en'

interface HistoryItem {
  dictId: DictionaryId
  entryId: string
}

export const DictionaryView: React.FC<PaneViewProps> = (props) => {
  const t = useTranslation('dictionary')
  const setAction = useSetAction()
  const [jumpTarget, setJumpTarget] = useDictionaryJump()

  const [indexesMap, setIndexesMap] = useState<
    Record<string, PresetDictionaryIndex>
  >({})
  const [orderedIds, setOrderedIds] = useState<DictionaryId[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [importStatus, setImportStatus] = useState<{
    kind: 'idle' | 'importing' | 'success' | 'error'
    message?: string
  }>({ kind: 'idle' })
  const [scope, setScope] = useState<ScopeFilter>('all')
  const [query, setQuery] = useState('')
  const [activeLetter, setActiveLetter] = useState<string>('')
  const [langView, setLangView] = useState<LangViewMode>('bilingual')
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [historyPos, setHistoryPos] = useState(-1)
  const [copied, setCopied] = useState(false)
  const [entrySavedVocab, setEntrySavedVocab] = useState(false)
  const [vocabExported, setVocabExported] = useState<'md' | 'anki' | null>(null)
  const detailScrollRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const vocabItems =
    useLiveQuery(
      () => (db ? db.vocab.orderBy('createdAt').reverse().toArray() : []),
      [],
    ) ?? EMPTY_VOCAB

  const reloadDictionaries = useCallback((showLoading = false) => {
    let cancelled = false
    if (showLoading) setLoading(true)
    loadPresetDictionaries(ALL_PRESET_DICT_IDS, true)
      .then((loaded) => {
        if (cancelled) return
        const next: Record<string, PresetDictionaryIndex> = {}
        const ids: DictionaryId[] = []
        for (const idx of loaded) {
          next[idx.meta.id] = idx
          ids.push(idx.meta.id)
        }
        setIndexesMap(next)
        setOrderedIds(ids)
        if (loaded.length === 0) {
          setLoadError('Failed to load preset dictionaries')
        } else {
          setLoadError('')
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : 'Failed to load dictionaries',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const cancel = reloadDictionaries(true)
    const unsub = subscribeCustomDictChanges(() => {
      reloadDictionaries(false)
    })
    return () => {
      cancel()
      unsub()
    }
  }, [reloadDictionaries])

  const loadedIndexes = useMemo(() => {
    return orderedIds
      .map((id) => indexesMap[id])
      .filter((idx): idx is PresetDictionaryIndex => Boolean(idx))
  }, [orderedIds, indexesMap])

  const customIndexes = useMemo(
    () => loadedIndexes.filter((idx) => idx.meta.isCustom),
    [loadedIndexes],
  )

  const activeIndexes = useMemo(() => {
    if (scope === 'vocab') return []
    if (scope === 'all') return loadedIndexes
    const single = indexesMap[scope]
    return single ? [single] : []
  }, [scope, loadedIndexes, indexesMap])

  const openEntry = useCallback(
    (dictId: DictionaryId, entryId: string) => {
      setHistory((prev) => {
        const sliced = prev.slice(0, historyPos + 1)
        const last = sliced[sliced.length - 1]
        if (last && last.dictId === dictId && last.entryId === entryId) {
          return sliced
        }
        return [...sliced, { dictId, entryId }]
      })
      setHistoryPos((prev) => prev + 1)
    },
    [historyPos],
  )

  // Handle external navigation (from TranslatePopup, CommandPalette, or KBView)
  useEffect(() => {
    if (!jumpTarget || loadedIndexes.length === 0) return
    if (jumpTarget.dictId) {
      setScope(jumpTarget.dictId)
    }
    if (jumpTarget.entryId) {
      const targetDictId =
        jumpTarget.dictId && jumpTarget.dictId !== 'all'
          ? jumpTarget.dictId
          : loadedIndexes.find((idx) => idx.byId.has(jumpTarget.entryId!))?.meta
              .id
      if (
        targetDictId &&
        indexesMap[targetDictId]?.byId.has(jumpTarget.entryId)
      ) {
        setHistory((prev) => {
          const sliced = prev.slice(0, historyPos + 1)
          const last = sliced[sliced.length - 1]
          if (
            last &&
            last.dictId === targetDictId &&
            last.entryId === jumpTarget.entryId
          ) {
            return sliced
          }
          return [
            ...sliced,
            { dictId: targetDictId, entryId: jumpTarget.entryId! },
          ]
        })
        setHistoryPos((prev) => prev + 1)
      }
    } else {
      setHistory([])
      setHistoryPos(-1)
    }
    setJumpTarget(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTarget, loadedIndexes.length])

  const safePos = Math.min(historyPos, history.length - 1)
  const currentItem = safePos >= 0 ? history[safePos] ?? null : null
  const currentIndex = currentItem
    ? indexesMap[currentItem.dictId] ?? null
    : null
  const currentEntry: DictEntry | null =
    currentItem && currentIndex
      ? currentIndex.byId.get(currentItem.entryId) ?? null
      : null

  useEffect(() => {
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0
    }
    setCopied(false)
    let cancelled = false
    if (!currentEntry) {
      setEntrySavedVocab(false)
      return
    }
    isVocabSaved(currentEntry.zh, currentEntry.dictTitle)
      .then((saved) => {
        if (!cancelled) setEntrySavedVocab(saved)
      })
      .catch(() => {
        if (!cancelled) setEntrySavedVocab(false)
      })
    return () => {
      cancelled = true
    }
  }, [currentEntry])

  const availableLetters = useMemo(() => {
    const set = new Set<string>()
    for (const idx of activeIndexes) {
      for (const l of idx.letters) set.add(l)
    }
    return [...set].sort()
  }, [activeIndexes])

  const [deferredQuery, setDeferredQuery] = useState('')
  useEffect(() => {
    if (!query.trim()) {
      setDeferredQuery('')
      return
    }
    const id = window.setTimeout(() => setDeferredQuery(query), 60)
    return () => window.clearTimeout(id)
  }, [query])

  const hits = useMemo(() => {
    if (activeIndexes.length === 0) return []
    const limit = deferredQuery.trim() ? 80 : 120
    return searchInIndexes(
      activeIndexes,
      deferredQuery,
      activeLetter || undefined,
      limit,
    )
  }, [activeIndexes, deferredQuery, activeLetter])

  const filteredVocab = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    if (!q) return vocabItems
    return vocabItems.filter(
      (item) =>
        item.term.toLowerCase().includes(q) ||
        (item.termsLine?.toLowerCase().includes(q) ?? false) ||
        item.definition.toLowerCase().includes(q) ||
        (item.bookTitle?.toLowerCase().includes(q) ?? false),
    )
  }, [vocabItems, deferredQuery])

  const totalEntriesCount = useMemo(
    () => activeIndexes.reduce((sum, idx) => sum + idx.entries.length, 0),
    [activeIndexes],
  )

  const resolveCrossRef = useCallback(
    (rawBracketed: string): DictEntry | null => {
      if (!currentIndex) return null
      const inner = rawBracketed.slice(1, -1).trim()
      const norm = normalizeDictKey(inner)
      const mapped = OCR_REF_ALIASES[norm] ?? norm
      return currentIndex.exactMap.get(mapped) ?? null
    },
    [currentIndex],
  )

  const handleCopyEntry = useCallback(() => {
    if (!currentEntry) return
    const pageTag = currentEntry.page > 0 ? `p.${currentEntry.page}` : ''
    const header = `${currentEntry.zh} (${formatEntryTermsLine(
      currentEntry,
    )}) — 《${currentEntry.dictTitle}》${pageTag}`
    const sections = [header]
    if (currentEntry.body && langView !== 'en') sections.push(currentEntry.body)
    if (currentEntry.enBody && langView !== 'zh')
      sections.push(currentEntry.enBody)
    copy(sections.join('\n\n'))
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }, [currentEntry, langView])

  const handleSaveEntryVocab = useCallback(async () => {
    if (!currentEntry) return
    const activeTab = reader.focusedDocumentTab
    const saved = await saveVocabItem({
      term: currentEntry.zh,
      dictTitle: currentEntry.dictTitle,
      termsLine: formatEntryTermsLine(currentEntry) || undefined,
      definition: currentEntry.body || currentEntry.enBody || '',
      bookTitle: activeTab?.book.name,
      page: currentEntry.page > 0 ? currentEntry.page : undefined,
    })
    if (saved) setEntrySavedVocab(true)
  }, [currentEntry])

  const handleSearchInActiveBook = useCallback(() => {
    if (!currentEntry) return
    const activeTab = reader.focusedBookTab ?? reader.focusedPdfTab
    if (!activeTab) return
    const primaryZh = currentEntry.zh.split(/\s*\/\s*/)[0] ?? currentEntry.zh
    setAction('search')
    activeTab.setKeyword(primaryZh)
  }, [currentEntry, setAction])

  const handleImportFiles = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files
      if (!files || files.length === 0) return
      setImportStatus({ kind: 'importing' })
      try {
        const record = await importCustomDictionaryFiles(files)
        setScope(record.id)
        setHistory([])
        setHistoryPos(-1)
        setImportStatus({
          kind: 'success',
          message: t('import_success')
            .replace('{title}', record.title)
            .replace('{count}', String(record.entryCount)),
        })
        window.setTimeout(() => {
          setImportStatus((prev) =>
            prev.kind === 'success' ? { kind: 'idle' } : prev,
          )
        }, 4000)
      } catch (err) {
        setImportStatus({
          kind: 'error',
          message: err instanceof Error ? err.message : t('import_failed'),
        })
      } finally {
        e.target.value = ''
      }
    },
    [t],
  )

  const handleDeleteCustomDict = useCallback(async (dictId: string) => {
    await deleteCustomDictionary(dictId)
    setScope('all')
    setHistory([])
    setHistoryPos(-1)
  }, [])

  const handleExportVocabObsidian = useCallback(() => {
    if (vocabItems.length === 0) return
    const md = buildVocabObsidianMarkdown(vocabItems)
    downloadTextFile('noesisflow-vocab.md', md, 'text/markdown;charset=utf-8')
    setVocabExported('md')
    window.setTimeout(() => setVocabExported(null), 1600)
  }, [vocabItems])

  const handleExportVocabAnki = useCallback(() => {
    if (vocabItems.length === 0) return
    const tsv = buildVocabAnkiTsv(vocabItems)
    downloadTextFile(
      'noesisflow-vocab-anki.tsv',
      tsv,
      'text/tab-separated-values;charset=utf-8',
    )
    setVocabExported('anki')
    window.setTimeout(() => setVocabExported(null), 1600)
  }, [vocabItems])

  const backlinks = useMemo(() => {
    if (!currentIndex || !currentEntry) return []
    return currentIndex.backlinks.get(currentEntry.id) ?? []
  }, [currentIndex, currentEntry])

  const canGoBack = safePos > 0
  const canGoForward = safePos >= 0 && safePos < history.length - 1

  const activeScopeMeta =
    scope === 'all' || scope === 'vocab'
      ? null
      : indexesMap[scope]?.meta ??
        PRESET_DICTIONARIES.find((d) => d.id === scope)

  return (
    <PaneView {...props}>
      <Pane
        headline={t('title')}
        className="flex h-full flex-col px-3 pt-1 pb-3"
      >
        {/* Dictionary Scope Switcher + Vocab Tab + Import Button */}
        <div className="mb-2 flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setScope('all')
              setHistory([])
              setHistoryPos(-1)
            }}
            className={clsx(
              'rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              scope === 'all'
                ? 'bg-primary text-on-primary border-primary'
                : 'bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface',
            )}
          >
            {t('scope_all')}
          </button>

          {PRESET_DICTIONARIES.map((meta) => {
            const loaded = indexesMap[meta.id]
            const active = scope === meta.id
            return (
              <button
                key={meta.id}
                type="button"
                onClick={() => {
                  setScope(meta.id)
                  setHistory([])
                  setHistoryPos(-1)
                }}
                className={clsx(
                  'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface',
                )}
              >
                <span>{meta.shortTitle}</span>
                {loaded && (
                  <span
                    className={clsx(
                      'font-mono text-[10px]',
                      active ? 'opacity-80' : 'text-outline',
                    )}
                  >
                    {loaded.entries.length}
                  </span>
                )}
              </button>
            )
          })}

          {customIndexes.map((idx) => {
            const active = scope === idx.meta.id
            return (
              <button
                key={idx.meta.id}
                type="button"
                onClick={() => {
                  setScope(idx.meta.id)
                  setHistory([])
                  setHistoryPos(-1)
                }}
                title={idx.meta.title}
                className={clsx(
                  'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface',
                )}
              >
                <span className="max-w-[84px] truncate">
                  {idx.meta.shortTitle}
                </span>
                <span
                  className={clsx(
                    'font-mono text-[10px]',
                    active ? 'opacity-80' : 'text-outline',
                  )}
                >
                  {idx.entries.length}
                </span>
              </button>
            )
          })}

          <button
            type="button"
            onClick={() => {
              setScope('vocab')
              setHistory([])
              setHistoryPos(-1)
            }}
            className={clsx(
              'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              scope === 'vocab'
                ? 'bg-primary text-on-primary border-primary'
                : 'bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface',
            )}
          >
            <MdBookmark size={12} />
            <span>{t('vocab_tab')}</span>
            {vocabItems.length > 0 && (
              <span
                className={clsx(
                  'font-mono text-[10px]',
                  scope === 'vocab' ? 'opacity-80' : 'text-outline',
                )}
              >
                {vocabItems.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importStatus.kind === 'importing'}
            title={t('import_hint')}
            className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-primary inline-flex items-center gap-1 rounded-lg border border-dashed px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50"
          >
            <MdUploadFile size={13} />
            <span>
              {importStatus.kind === 'importing'
                ? t('importing')
                : t('import_btn')}
            </span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".ifo,.idx,.dict,.dz,.gz,.json,.csv,.tsv"
            onChange={handleImportFiles}
            className="hidden"
          />
        </div>

        {/* Import Feedback Banner */}
        {importStatus.kind === 'success' && importStatus.message && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            <span className="truncate">{importStatus.message}</span>
            <button
              type="button"
              onClick={() => setImportStatus({ kind: 'idle' })}
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <MdClear size={13} />
            </button>
          </div>
        )}
        {importStatus.kind === 'error' && importStatus.message && (
          <div className="bg-error-container/50 text-error mb-2 flex items-start justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11px]">
            <span>{importStatus.message}</span>
            <button
              type="button"
              onClick={() => setImportStatus({ kind: 'idle' })}
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <MdClear size={13} />
            </button>
          </div>
        )}

        {/* Source Attribution Banner (hidden in Vocab mode) */}
        {scope !== 'vocab' && (
          <div className="bg-surface1 border-outline-variant/50 mb-2 rounded-xl border px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <MdMenuBook size={15} className="text-primary shrink-0" />
                <span className="typescale-label-medium text-on-surface truncate font-medium">
                  {activeScopeMeta
                    ? activeScopeMeta.title
                    : t('all_presets_title')}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {totalEntriesCount > 0 && (
                  <span className="bg-primary-container/70 text-on-primary-container rounded-full px-2 py-0.5 font-mono text-[10px] font-medium">
                    {totalEntriesCount}
                  </span>
                )}
                {activeScopeMeta?.isCustom && (
                  <button
                    type="button"
                    onClick={() => handleDeleteCustomDict(activeScopeMeta.id)}
                    title={t('delete_custom')}
                    className="text-outline hover:text-error rounded p-0.5 transition-colors"
                  >
                    <MdDeleteOutline size={15} />
                  </button>
                )}
              </div>
            </div>
            <div className="text-outline mt-0.5 truncate text-[11px]">
              {activeScopeMeta
                ? activeScopeMeta.author
                : t('all_presets_author')}
            </div>
          </div>
        )}

        {/* Search Input */}
        <div className="relative mb-2">
          <MdSearch
            size={16}
            className="text-outline pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              if (currentEntry) {
                setHistory([])
                setHistoryPos(-1)
              }
            }}
            placeholder={
              scope === 'vocab'
                ? t('vocab_search_placeholder')
                : t('search_placeholder')
            }
            className="bg-surface1 border-outline-variant/60 text-on-surface placeholder:text-outline focus:border-primary w-full rounded-xl border py-1.5 pl-8 pr-7 text-xs outline-none transition-colors"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-outline hover:text-on-surface absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5"
              aria-label="Clear search"
            >
              <MdClear size={14} />
            </button>
          )}
        </div>

        {/* Vocabulary Notebook Mode */}
        {scope === 'vocab' && (
          <div className="flex min-h-0 flex-1 flex-col">
            {vocabItems.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-outline text-[11px]">
                  {t('vocab_count').replace(
                    '{count}',
                    String(vocabItems.length),
                  )}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleExportVocabObsidian}
                    className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface-variant hover:text-on-surface inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
                  >
                    {vocabExported === 'md' ? (
                      <MdCheck size={12} className="text-emerald-600" />
                    ) : (
                      <MdDescription size={12} className="text-primary" />
                    )}
                    <span>Obsidian .md</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportVocabAnki}
                    className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface-variant hover:text-on-surface inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
                  >
                    {vocabExported === 'anki' ? (
                      <MdCheck size={12} className="text-emerald-600" />
                    ) : (
                      <MdSchool size={12} className="text-primary" />
                    )}
                    <span>Anki .tsv</span>
                  </button>
                </div>
              </div>
            )}

            <div className="scroll min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
              {filteredVocab.length === 0 ? (
                <div className="text-outline px-3 py-8 text-center text-xs leading-relaxed">
                  {vocabItems.length === 0 ? t('vocab_empty') : t('no_results')}
                </div>
              ) : (
                filteredVocab.map((item) => (
                  <div
                    key={item.id}
                    className="bg-surface1 border-outline-variant/50 rounded-xl border p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-on-surface text-[13px] font-semibold">
                          {item.term}
                        </div>
                        <div className="text-outline mt-0.5 truncate text-[10.5px]">
                          {item.dictTitle}
                          {item.page ? ` · p.${item.page}` : ''}
                          {item.bookTitle ? ` · ${item.bookTitle}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteVocabItem(item.id)}
                        title={t('vocab_remove')}
                        className="text-outline hover:text-error shrink-0 rounded p-0.5 transition-colors"
                      >
                        <MdDeleteOutline size={15} />
                      </button>
                    </div>
                    {item.termsLine && (
                      <div className="text-primary mt-1 truncate text-[11px]">
                        {item.termsLine}
                      </div>
                    )}
                    {item.definition && (
                      <div className="text-on-surface-variant line-clamp-3 mt-1.5 text-[11.5px] leading-relaxed">
                        {item.definition}
                      </div>
                    )}
                    {item.quote && (
                      <blockquote className="border-primary/40 text-outline line-clamp-2 mt-1.5 border-l-2 pl-2 text-[11px] italic">
                        {item.quote}
                      </blockquote>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {scope !== 'vocab' && loadError && (
          <div className="bg-error-container/50 text-error rounded-xl p-3 text-xs">
            {loadError}
          </div>
        )}

        {scope !== 'vocab' &&
          loading &&
          loadedIndexes.length === 0 &&
          !loadError && (
            <div className="text-outline py-8 text-center text-xs">
              {t('loading')}
            </div>
          )}

        {/* Entry Detail View */}
        {scope !== 'vocab' && currentEntry && currentIndex && (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Navigation Row */}
            <div className="border-outline-variant/40 mb-2 flex items-center justify-between gap-1 border-b pb-1.5">
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setHistory([])
                    setHistoryPos(-1)
                  }}
                  className="text-primary hover:bg-primary/10 rounded-md px-2 py-1 text-xs font-medium transition-colors"
                >
                  ← {t('all_entries')}
                </button>
                {canGoBack && (
                  <button
                    type="button"
                    onClick={() => setHistoryPos((p) => Math.max(0, p - 1))}
                    title={t('back')}
                    className="text-on-surface-variant hover:bg-on-surface/5 rounded-md p-1"
                  >
                    <MdArrowBack size={15} />
                  </button>
                )}
                {canGoForward && (
                  <button
                    type="button"
                    onClick={() =>
                      setHistoryPos((p) => Math.min(history.length - 1, p + 1))
                    }
                    title={t('forward')}
                    className="text-on-surface-variant hover:bg-on-surface/5 rounded-md p-1"
                  >
                    <MdArrowForward size={15} />
                  </button>
                )}
              </div>
              <span className="text-outline truncate font-mono text-[10px]">
                {currentEntry.dictShortTitle}
                {currentEntry.page > 0 ? ` · p.${currentEntry.page}` : ''}
              </span>
            </div>

            {/* Scrollable Scholarly Entry Card */}
            <div
              ref={detailScrollRef}
              className="scroll min-h-0 flex-1 select-text space-y-3 overflow-y-auto pr-1"
            >
              <div className="space-y-1.5">
                <h3 className="text-on-surface text-base font-semibold leading-snug">
                  {currentEntry.zh}
                </h3>

                {/* Multilingual Headword Chips */}
                <div className="flex flex-wrap gap-1">
                  {currentEntry.en.map((term) => (
                    <span
                      key={`en-${term}`}
                      className="bg-primary-container/60 text-on-primary-container rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                    >
                      英 · {term}
                    </span>
                  ))}
                  {currentEntry.fr.map((term) => (
                    <span
                      key={`fr-${term}`}
                      className="bg-secondary-container/70 text-on-secondary-container rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                    >
                      法 · {term}
                    </span>
                  ))}
                  {currentEntry.de.map((term) => (
                    <span
                      key={`de-${term}`}
                      className="bg-surface-variant text-on-surface-variant rounded-md px-1.5 py-0.5 text-[11px]"
                    >
                      德 · {term}
                    </span>
                  ))}
                  {currentEntry.other.map((term) => (
                    <span
                      key={`ot-${term}`}
                      className="bg-surface-variant text-on-surface-variant rounded-md px-1.5 py-0.5 text-[11px]"
                    >
                      {term}
                    </span>
                  ))}
                </div>

                {currentEntry.aliases.length > 0 && (
                  <div className="text-outline text-[11px] leading-relaxed">
                    {t('aliases')}:{' '}
                    {currentEntry.aliases.slice(0, 8).join(' · ')}
                  </div>
                )}
              </div>

              {/* Action Strip & Bilingual Mode Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleSaveEntryVocab}
                    className={clsx(
                      'border-outline-variant/60 inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition-colors',
                      entrySavedVocab
                        ? 'border-amber-500/50 text-amber-600 dark:text-amber-400'
                        : 'bg-surface1 text-on-surface-variant hover:text-on-surface',
                    )}
                  >
                    {entrySavedVocab ? (
                      <MdStar size={13} />
                    ) : (
                      <MdStarBorder size={13} />
                    )}
                    <span>
                      {entrySavedVocab ? t('saved_vocab') : t('save_vocab')}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyEntry}
                    className={clsx(
                      'border-outline-variant/60 inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition-colors',
                      copied
                        ? 'border-emerald-500/50 text-emerald-600 dark:text-emerald-400'
                        : 'bg-surface1 text-on-surface-variant hover:text-on-surface',
                    )}
                  >
                    {copied ? (
                      <MdCheck size={13} />
                    ) : (
                      <MdContentCopy size={13} />
                    )}
                    <span>{copied ? t('copied') : t('copy')}</span>
                  </button>
                  {(reader.focusedBookTab || reader.focusedPdfTab) && (
                    <button
                      type="button"
                      onClick={handleSearchInActiveBook}
                      className="bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition-colors"
                    >
                      <MdSearch size={13} />
                      <span>{t('search_in_book')}</span>
                    </button>
                  )}
                </div>

                {currentEntry.enBody && (
                  <div className="bg-surface-variant/70 inline-flex rounded-lg p-0.5 text-[10.5px]">
                    {(
                      [
                        ['zh', t('lang_zh')],
                        ['bilingual', t('lang_bilingual')],
                        ['en', t('lang_en')],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setLangView(key)}
                        className={clsx(
                          'rounded-md px-1.5 py-0.5 transition-colors',
                          langView === key
                            ? 'bg-surface text-primary font-medium shadow-sm'
                            : 'text-outline hover:text-on-surface',
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Chinese / Primary Body Paragraphs */}
              {currentEntry.body &&
                (!currentEntry.enBody || langView !== 'en') && (
                  <div className="text-on-surface space-y-2.5 text-[12.5px] leading-relaxed">
                    {currentEntry.body.split('\n\n').map((para, pIdx) => {
                      const isNote = para.startsWith('【注】')
                      const segments = para.split(CROSS_REF_REGEX)
                      return (
                        <p
                          key={pIdx}
                          className={clsx(
                            isNote
                              ? 'bg-surface1 border-outline-variant/60 text-on-surface-variant rounded-lg border p-2 text-[11.5px]'
                              : 'text-justify',
                          )}
                        >
                          {segments.map((seg, sIdx) => {
                            if (sIdx % 2 === 1) {
                              const target = resolveCrossRef(seg)
                              if (target && target.uid !== currentEntry.uid) {
                                return (
                                  <button
                                    key={sIdx}
                                    type="button"
                                    onClick={() =>
                                      openEntry(target.dictId, target.id)
                                    }
                                    title={`${
                                      target.zh
                                    } (${formatEntryTermsLine(target)})`}
                                    className="text-primary hover:bg-primary/10 mx-0.5 inline rounded px-0.5 font-medium underline decoration-dotted underline-offset-2"
                                  >
                                    {seg}
                                  </button>
                                )
                              }
                            }
                            return (
                              <React.Fragment key={sIdx}>{seg}</React.Fragment>
                            )
                          })}
                        </p>
                      )
                    })}
                  </div>
                )}

              {/* Parallel English Body Paragraphs (for bilingual Western Philosophy entries) */}
              {currentEntry.enBody && langView !== 'zh' && (
                <div
                  className={clsx(
                    'text-on-surface-variant space-y-2 text-[12px] leading-relaxed',
                    langView === 'bilingual' &&
                      'border-outline-variant/40 border-t pt-2.5',
                  )}
                >
                  {langView === 'bilingual' && (
                    <div className="typescale-label-small text-outline font-medium">
                      English Original
                    </div>
                  )}
                  {currentEntry.enBody.split('\n\n').map((para, idx) => (
                    <p key={idx} className="text-justify">
                      {para}
                    </p>
                  ))}
                </div>
              )}

              {/* See Also Graph */}
              {currentEntry.seeAlso.length > 0 && (
                <div className="border-outline-variant/40 space-y-1.5 border-t pt-2.5">
                  <div className="typescale-label-small text-outline font-medium">
                    {t('see_also')}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {currentEntry.seeAlso.map((refId) => {
                      const target = currentIndex.byId.get(refId)
                      if (!target) return null
                      return (
                        <button
                          key={refId}
                          type="button"
                          onClick={() => openEntry(target.dictId, target.id)}
                          className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors"
                        >
                          <span className="font-medium">{target.zh}</span>
                          {(target.fr[0] || target.en[0]) && (
                            <span className="text-outline text-[10px]">
                              {target.fr[0] || target.en[0]}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Backlinks Graph */}
              {backlinks.length > 0 && (
                <div className="border-outline-variant/40 space-y-1.5 border-t pt-2.5 pb-2">
                  <div className="typescale-label-small text-outline font-medium">
                    {t('referenced_by')} ({backlinks.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {backlinks.slice(0, 16).map((ref) => (
                      <button
                        key={ref.uid}
                        type="button"
                        onClick={() => openEntry(ref.dictId, ref.id)}
                        className="text-on-surface-variant hover:text-primary hover:bg-primary/5 rounded-md px-1.5 py-0.5 text-[11px] transition-colors"
                      >
                        {ref.zh}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Entry Browser List */}
        {scope !== 'vocab' && loadedIndexes.length > 0 && !currentEntry && (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* A-Z Letter Strip */}
            <div className="mb-2 flex flex-wrap gap-0.5">
              <button
                type="button"
                onClick={() => setActiveLetter('')}
                className={clsx(
                  'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  activeLetter === ''
                    ? 'bg-primary text-on-primary'
                    : 'text-outline hover:bg-on-surface/5 hover:text-on-surface',
                )}
              >
                {t('all_letters')}
              </button>
              {availableLetters.map((letter) => (
                <button
                  key={letter}
                  type="button"
                  onClick={() =>
                    setActiveLetter((prev) => (prev === letter ? '' : letter))
                  }
                  className={clsx(
                    'rounded px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors',
                    activeLetter === letter
                      ? 'bg-primary text-on-primary'
                      : 'text-outline hover:bg-on-surface/5 hover:text-on-surface',
                  )}
                >
                  {letter}
                </button>
              ))}
            </div>

            {/* Results List */}
            <div className="scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
              {hits.length === 0 ? (
                <div className="text-outline py-8 text-center text-xs">
                  {t('no_results')}
                </div>
              ) : (
                <>
                  {hits.map(({ entry, matchType }) => (
                    <button
                      key={entry.uid}
                      type="button"
                      onClick={() => openEntry(entry.dictId, entry.id)}
                      className="bg-surface1 border-outline-variant/40 hover:border-primary/60 group block w-full rounded-xl border p-2.5 text-left transition-colors"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="typescale-body-medium text-on-surface group-hover:text-primary truncate font-medium">
                          {entry.zh}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {scope === 'all' && (
                            <span className="bg-surface-variant text-on-surface-variant rounded px-1 py-0.5 text-[9.5px]">
                              {entry.dictShortTitle}
                            </span>
                          )}
                          {entry.page > 0 && (
                            <span className="text-outline font-mono text-[10px]">
                              p.{entry.page}
                            </span>
                          )}
                        </div>
                      </div>
                      {formatEntryTermsLine(entry) && (
                        <div className="text-on-surface-variant mt-0.5 truncate text-[11px]">
                          {formatEntryTermsLine(entry)}
                        </div>
                      )}
                      <div className="text-outline line-clamp-2 mt-1 text-[11px] leading-snug">
                        {entry.summary}
                      </div>
                      {query.trim() && matchType === 'body' && (
                        <span className="bg-surface-variant text-outline mt-1 inline-block rounded px-1.5 py-0.5 text-[10px]">
                          {t('match_body')}
                        </span>
                      )}
                    </button>
                  ))}
                  {!query.trim() && totalEntriesCount > hits.length && (
                    <div className="text-outline py-2 text-center text-[11px]">
                      {t('showing_subset')
                        .replace('{shown}', String(hits.length))
                        .replace('{total}', String(totalEntriesCount))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </Pane>
    </PaneView>
  )
}

export default DictionaryView
