import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  MdAutoStories,
  MdBolt,
  MdClear,
  MdClose,
  MdDelete,
  MdFileUpload,
  MdFolder,
  MdInfoOutline,
  MdLabelOutline,
  MdLibraryBooks,
  MdMenuBook,
  MdNoteAdd,
  MdSearch,
  MdSelectAll,
  MdStop,
} from 'react-icons/md'

import {
  useAIConfig,
  useDictionaryJump,
  useLibrary,
  useSetAction,
  useTranslation,
} from '@flow/reader/hooks'

import {
  getEnabledPresetDictIds,
  resolveEmbeddingProviderConfig,
} from '../../aiConfig'
import { searchKBHybrid } from '../../bookAI/kbSearch'
import type { KBIndexMode, KnowledgeBase } from '../../knowledgeBase/types'
import { testEmbedding } from '../../utils/aiTest'
import type { ChunkPreset } from '../../utils/docParser'
import {
  PRESET_DICTIONARIES,
  type PresetDictionaryId,
} from '../../utils/presetDicts'
import {
  deleteKB,
  getAllKBs,
  getDisplayPath,
  ingestBookFromLibrary,
  ingestDocument,
  initStorage,
  reconnectFolder,
  renameKB,
  switchToSQLite,
  toggleKB,
  upgradeKBToVector,
  type RAGResult,
} from '../../utils/rag'
import { Button } from '../Button'
import { KBDetailModal } from '../KBDetailModal'
import { Pane, PaneView, PaneViewProps } from '../base'

type ImportTab = 'file' | 'library' | 'note'

const ACCEPTED_EXTENSIONS = ['.pdf', '.epub', '.md', '.markdown', '.txt']

function isSupportedKBFile(file: File): boolean {
  const lower = file.name.toLowerCase()
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function stripExt(name: string): string {
  return name.replace(/\.(pdf|epub|md|markdown|txt)$/i, '')
}

export const KBView: React.FC<PaneViewProps> = (props) => {
  const [config, setConfig] = useAIConfig()
  const setAction = useSetAction()
  const [, setDictionaryJump] = useDictionaryJump()
  const libraryBooks = useLibrary()
  const t = useTranslation()

  const enabledDictIds = getEnabledPresetDictIds(config)
  const embeddingConfig = resolveEmbeddingProviderConfig(config)

  const [kbs, setKbs] = useState<KnowledgeBase[]>([])
  const [storagePath, setStoragePath] = useState('')
  const [needsReconnect, setNeedsReconnect] = useState(false)

  // Import workspace state
  const [importTab, setImportTab] = useState<ImportTab>('file')
  const [indexMode, setIndexMode] = useState<KBIndexMode>(() =>
    embeddingConfig ? 'hybrid' : 'keyword',
  )
  const [chunkPreset, setChunkPreset] = useState<ChunkPreset>('balanced')
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Paste note form state
  const [noteTitle, setNoteTitle] = useState('')
  const [noteTags, setNoteTags] = useState('')
  const [noteText, setNoteText] = useState('')

  // Ingestion queue progress & cancellation
  const [processing, setProcessing] = useState(false)
  const [progressMsg, setProgressMsg] = useState('')
  const [progressCurrent, setProgressCurrent] = useState(0)
  const [progressTotal, setProgressTotal] = useState(0)
  const [statusError, setStatusError] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  // Live Retrieval Test Sandbox
  const [testQuery, setTestQuery] = useState('')
  const [testingRetrieval, setTestingRetrieval] = useState(false)
  const [testMode, setTestMode] = useState<'hybrid' | 'keyword' | null>(null)
  const [testResults, setTestResults] = useState<RAGResult[] | null>(null)

  // Tag group filter
  const [activeTag, setActiveTag] = useState<string>('')

  // Batch select
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  // Inline rename
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const editInputRef = useRef<HTMLInputElement>(null)

  // Detail modal
  const [detailKb, setDetailKb] = useState<KnowledgeBase | null>(null)

  useEffect(() => {
    // Auto-switch default index mode when user configures/removes embedding model
    if (!embeddingConfig && indexMode === 'hybrid') {
      setIndexMode('keyword')
    }
  }, [embeddingConfig, indexMode])

  useEffect(() => {
    let cancelled = false
    initStorage()
      .then((ok) => {
        if (cancelled) return
        if (ok) {
          setStoragePath(getDisplayPath())
        } else {
          const path = getDisplayPath()
          if (path) setNeedsReconnect(true)
        }
      })
      .catch((error) => {
        console.error('[KB] storage init failed:', error)
      })
      .then(() => getAllKBs())
      .then((loaded) => {
        if (!cancelled) setKbs(loaded)
      })
      .catch((error) => {
        console.error('[KB] failed to load knowledge bases:', error)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus()
      editInputRef.current.select()
    }
  }, [editingId])

  const togglePresetDict = (id: PresetDictionaryId) => {
    const next = enabledDictIds.includes(id)
      ? enabledDictIds.filter((x) => x !== id)
      : [...enabledDictIds, id]
    setConfig({
      ...config,
      enabledPresetDicts: next,
      enableLacanDict: next.includes('lacan-evans'),
    })
  }

  const refreshKBs = async () => {
    const updated = await getAllKBs()
    setKbs(updated)
    return updated
  }

  const handleSelectFolder = async () => {
    try {
      const path = await switchToSQLite()
      setStoragePath(path)
      setNeedsReconnect(false)
      await refreshKBs()
    } catch {
      // cancelled
    }
  }

  const handleReconnect = async () => {
    const path = await reconnectFolder()
    if (path) {
      setStoragePath(path)
      setNeedsReconnect(false)
      await refreshKBs()
    }
  }

  const cancelCurrentJob = () => {
    abortRef.current?.abort()
  }

  const verifyEmbeddingIfNeeded = async (
    wantMode: KBIndexMode,
  ): Promise<boolean> => {
    if (wantMode === 'keyword') return true
    if (!embeddingConfig) {
      setStatusError(t('kb.embedding_not_configured'))
      return false
    }
    setProgressMsg(t('kb.testing_embedding'))
    const test = await testEmbedding(embeddingConfig)
    if (!test.ok) {
      setStatusError(
        t('kb.embedding_unavailable').replace(
          '{error}',
          test.error || 'unknown error',
        ),
      )
      return false
    }
    return true
  }

  const ingestFileQueue = async (files: File[]) => {
    const supported = files.filter(isSupportedKBFile)
    if (supported.length === 0) {
      setStatusError(t('kb.unsupported_format'))
      return
    }

    setStatusError('')
    setProcessing(true)
    const abort = new AbortController()
    abortRef.current = abort

    try {
      const effectiveMode: KBIndexMode =
        indexMode === 'hybrid' && embeddingConfig ? 'hybrid' : 'keyword'
      const ok = await verifyEmbeddingIfNeeded(effectiveMode)
      if (!ok) return

      let currentList = await getAllKBs()

      for (let i = 0; i < supported.length; i++) {
        if (abort.signal.aborted) break
        const file = supported[i]!
        const cleanName = stripExt(file.name)
        const existing = currentList.find((kb) => kb.name === cleanName)
        let replaceKbId: string | undefined
        if (existing) {
          if (
            supported.length === 1 &&
            !confirm(t('kb.replace_confirm').replace('{name}', cleanName))
          ) {
            continue
          }
          replaceKbId = existing.id
        }

        const queuePrefix =
          supported.length > 1 ? `[${i + 1}/${supported.length}] ` : ''

        await ingestDocument(
          file,
          cleanName,
          effectiveMode === 'hybrid' ? embeddingConfig : null,
          {
            replaceKbId,
            indexMode: effectiveMode,
            chunkPreset,
            signal: abort.signal,
            onProgress: (p) => {
              setProgressCurrent(p.current)
              setProgressTotal(p.total)
              if (p.phase === 'parsing') {
                setProgressMsg(
                  p.total > 0
                    ? `${queuePrefix}${t('kb.parsing_progress')
                        .replace('{current}', String(p.current))
                        .replace('{total}', String(p.total))}`
                    : `${queuePrefix}${t('kb.parsing')}`,
                )
              } else if (p.phase === 'embedding') {
                let msg =
                  queuePrefix +
                  t('kb.embedding')
                    .replace('{{current}}', String(p.current))
                    .replace('{{total}}', String(p.total))
                if (p.errors) msg += ` (${p.errors} failed)`
                setProgressMsg(msg)
              } else {
                setProgressMsg(`${queuePrefix}${t('kb.saving')}`)
              }
            },
          },
        )
        currentList = await refreshKBs()
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setProgressMsg(t('kb.cancelled'))
      } else {
        setStatusError(err instanceof Error ? err.message : 'Import failed')
      }
    } finally {
      abortRef.current = null
      setProcessing(false)
      setProgressCurrent(0)
      setProgressTotal(0)
      setTimeout(() => setProgressMsg(''), 2200)
    }
  }

  const handleImportFromLibrary = async (bookId: string, bookName: string) => {
    if (processing) return
    setStatusError('')
    setProcessing(true)
    const abort = new AbortController()
    abortRef.current = abort

    try {
      const effectiveMode: KBIndexMode =
        indexMode === 'hybrid' && embeddingConfig ? 'hybrid' : 'keyword'
      const ok = await verifyEmbeddingIfNeeded(effectiveMode)
      if (!ok) return

      const cleanName = stripExt(bookName)
      const existing = kbs.find((kb) => kb.name === cleanName)
      const replaceKbId = existing?.id

      await ingestBookFromLibrary(
        bookId,
        bookName,
        effectiveMode === 'hybrid' ? embeddingConfig : null,
        {
          replaceKbId,
          indexMode: effectiveMode,
          chunkPreset,
          signal: abort.signal,
          onProgress: (p) => {
            setProgressCurrent(p.current)
            setProgressTotal(p.total)
            if (p.phase === 'parsing') {
              setProgressMsg(
                p.total > 0
                  ? t('kb.parsing_progress')
                      .replace('{current}', String(p.current))
                      .replace('{total}', String(p.total))
                  : t('kb.parsing'),
              )
            } else if (p.phase === 'embedding') {
              setProgressMsg(
                t('kb.embedding')
                  .replace('{{current}}', String(p.current))
                  .replace('{{total}}', String(p.total)),
              )
            } else {
              setProgressMsg(t('kb.saving'))
            }
          },
        },
      )
      await refreshKBs()
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setProgressMsg(t('kb.cancelled'))
      } else {
        setStatusError(err instanceof Error ? err.message : 'Import failed')
      }
    } finally {
      abortRef.current = null
      setProcessing(false)
      setProgressCurrent(0)
      setProgressTotal(0)
      setTimeout(() => setProgressMsg(''), 2200)
    }
  }

  const handleIngestNote = async () => {
    const title = noteTitle.trim()
    const body = noteText.trim()
    if (!title || !body || processing) return

    setStatusError('')
    setProcessing(true)
    const abort = new AbortController()
    abortRef.current = abort

    try {
      const effectiveMode: KBIndexMode =
        indexMode === 'hybrid' && embeddingConfig ? 'hybrid' : 'keyword'
      const ok = await verifyEmbeddingIfNeeded(effectiveMode)
      if (!ok) return

      const tags = noteTags
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const isMd = /^#{1,4}\s+/m.test(body)

      await ingestDocument(
        { text: body, format: isMd ? 'markdown' : 'note' },
        title,
        effectiveMode === 'hybrid' ? embeddingConfig : null,
        {
          indexMode: effectiveMode,
          chunkPreset,
          tags,
          signal: abort.signal,
          onProgress: (p) => {
            setProgressCurrent(p.current)
            setProgressTotal(p.total)
            setProgressMsg(
              p.phase === 'embedding'
                ? t('kb.embedding')
                    .replace('{{current}}', String(p.current))
                    .replace('{{total}}', String(p.total))
                : t('kb.saving'),
            )
          },
        },
      )
      setNoteTitle('')
      setNoteTags('')
      setNoteText('')
      await refreshKBs()
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setProgressMsg(t('kb.cancelled'))
      } else {
        setStatusError(err instanceof Error ? err.message : 'Import failed')
      }
    } finally {
      abortRef.current = null
      setProcessing(false)
      setProgressCurrent(0)
      setProgressTotal(0)
      setTimeout(() => setProgressMsg(''), 2200)
    }
  }

  const handleUpgradeKB = async (kb: KnowledgeBase) => {
    if (processing) return
    if (!embeddingConfig) {
      setStatusError(t('kb.embedding_not_configured'))
      return
    }
    setStatusError('')
    setProcessing(true)
    const abort = new AbortController()
    abortRef.current = abort

    try {
      const ok = await verifyEmbeddingIfNeeded('hybrid')
      if (!ok) return

      await upgradeKBToVector(kb.id, embeddingConfig, {
        signal: abort.signal,
        onProgress: (p) => {
          setProgressCurrent(p.current)
          setProgressTotal(p.total)
          setProgressMsg(
            p.phase === 'embedding'
              ? `${kb.name} · ${t('kb.embedding')
                  .replace('{{current}}', String(p.current))
                  .replace('{{total}}', String(p.total))}`
              : t('kb.saving'),
          )
        },
      })
      await refreshKBs()
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setProgressMsg(t('kb.cancelled'))
      } else {
        setStatusError(err instanceof Error ? err.message : 'Upgrade failed')
      }
    } finally {
      abortRef.current = null
      setProcessing(false)
      setProgressCurrent(0)
      setProgressTotal(0)
      setTimeout(() => setProgressMsg(''), 2200)
    }
  }

  const handleRunRetrievalTest = async () => {
    const q = testQuery.trim()
    if (!q) {
      setTestResults(null)
      setTestMode(null)
      return
    }
    setTestingRetrieval(true)
    try {
      const res = await searchKBHybrid(q, embeddingConfig, 5)
      setTestResults(res.results)
      setTestMode(res.mode)
    } catch {
      setTestResults([])
      setTestMode('keyword')
    } finally {
      setTestingRetrieval(false)
    }
  }

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? [...e.target.files] : []
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (files.length === 0) return
    await ingestFileQueue(files)
  }

  const handleToggle = async (kb: KnowledgeBase) => {
    const enabled = !kb.enabled
    setKbs((prev) => prev.map((k) => (k.id === kb.id ? { ...k, enabled } : k)))
    toggleKB(kb.id, enabled).catch(console.error)
  }

  const handleDelete = (kb: KnowledgeBase) => {
    setKbs((prev) => prev.filter((k) => k.id !== kb.id))
    deleteKB(kb.id).catch(console.error)
  }

  const startRename = (kb: KnowledgeBase) => {
    setEditingId(kb.id)
    setEditingName(kb.name)
  }

  const commitRename = async (kbId: string) => {
    const newName = editingName.trim()
    if (newName && newName !== kbs.find((k) => k.id === kbId)?.name) {
      setKbs((prev) =>
        prev.map((k) => (k.id === kbId ? { ...k, name: newName } : k)),
      )
      renameKB(kbId, newName).catch(console.error)
    }
    setEditingId(null)
  }

  const allTags = useMemo(() => {
    const set = new Set<string>()
    for (const kb of kbs) {
      const tags = kb.tags ?? kb.meta?.tags ?? []
      for (const tag of tags) set.add(tag)
    }
    return [...set]
  }, [kbs])

  const visibleKbs = useMemo(() => {
    if (!activeTag) return kbs
    return kbs.filter((kb) =>
      (kb.tags ?? kb.meta?.tags ?? []).includes(activeTag),
    )
  }, [kbs, activeTag])

  const kbNameMap = useMemo(
    () => new Map(kbs.map((kb) => [kb.id, kb.name])),
    [kbs],
  )

  const toggleGroupByTag = (enabled: boolean) => {
    for (const kb of visibleKbs) {
      toggleKB(kb.id, enabled).catch(console.error)
    }
    const ids = new Set(visibleKbs.map((k) => k.id))
    setKbs((prev) => prev.map((k) => (ids.has(k.id) ? { ...k, enabled } : k)))
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
        if (next.size === 0) setSelectMode(false)
      } else {
        next.add(id)
      }
      return next
    })
  }

  const selectAll = () => setSelectedIds(new Set(visibleKbs.map((k) => k.id)))
  const deselectAll = () => {
    setSelectedIds(new Set())
    setSelectMode(false)
  }

  const batchDelete = () => {
    for (const id of selectedIds) deleteKB(id).catch(console.error)
    setKbs((prev) => prev.filter((k) => !selectedIds.has(k.id)))
    deselectAll()
  }

  const batchToggle = (enabled: boolean) => {
    for (const id of selectedIds) toggleKB(id, enabled).catch(console.error)
    setKbs((prev) =>
      prev.map((k) => (selectedIds.has(k.id) ? { ...k, enabled } : k)),
    )
    deselectAll()
  }

  return (
    <PaneView {...props}>
      <Pane headline={t('kb.title')} className="space-y-3.5 px-3.5 pt-2 pb-6">
        {/* 1. Built-in Preset Scholarly Dictionaries */}
        <div className="bg-surface1 border-primary/30 space-y-2 rounded-xl border p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <MdMenuBook size={16} className="text-primary shrink-0" />
              <span className="typescale-label-medium text-on-surface font-medium">
                {t('kb.preset_dicts_title')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setDictionaryJump({ dictId: 'all' })
                setAction('dictionary')
              }}
              className="text-primary hover:bg-primary/10 shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors"
            >
              {t('kb.lacan_dict_open')}
            </button>
          </div>
          <div className="text-outline text-[11px] leading-snug">
            {t('kb.lacan_dict_hint')}
          </div>
          <div className="space-y-1.5 pt-0.5">
            {PRESET_DICTIONARIES.map((meta) => {
              const checked = enabledDictIds.includes(meta.id)
              return (
                <div
                  key={meta.id}
                  className={clsx(
                    'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition-colors',
                    checked
                      ? 'bg-surface border-primary/30'
                      : 'bg-surface/60 border-outline-variant/40 opacity-75',
                  )}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePresetDict(meta.id)}
                      className="accent-primary shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="typescale-body-small text-on-surface truncate font-medium">
                        {meta.title}
                      </div>
                      <div className="text-outline truncate text-[10.5px]">
                        {meta.author}
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setDictionaryJump({ dictId: meta.id })
                      setAction('dictionary')
                    }}
                    className="text-primary hover:bg-primary/10 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                  >
                    {t('kb.preset_dict_browse')}
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        {/* 2. Zero-Friction Multi-Source Import Workspace */}
        <div className="bg-surface1 border-outline-variant/50 space-y-2.5 rounded-xl border p-3">
          {/* Source Switcher Tabs */}
          <div className="bg-surface-variant/70 grid grid-cols-3 rounded-lg p-0.5 text-[11px]">
            {(
              [
                ['file', t('kb.tab.file'), MdFileUpload],
                ['library', t('kb.tab.library'), MdAutoStories],
                ['note', t('kb.tab.note'), MdNoteAdd],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setImportTab(key)}
                className={clsx(
                  'flex items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors',
                  importTab === key
                    ? 'bg-surface text-primary shadow-sm'
                    : 'text-outline hover:text-on-surface',
                )}
              >
                <Icon size={13} />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          {/* Index Mode & Chunk Granularity Controls */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]">
            <div className="bg-surface border-outline-variant/50 inline-flex rounded-lg border p-0.5">
              <button
                type="button"
                onClick={() => setIndexMode('keyword')}
                className={clsx(
                  'rounded-md px-2 py-0.5 transition-colors',
                  indexMode === 'keyword'
                    ? 'bg-primary text-on-primary font-medium'
                    : 'text-outline hover:text-on-surface',
                )}
              >
                {t('kb.mode.keyword')}
              </button>
              <button
                type="button"
                disabled={!embeddingConfig}
                title={
                  embeddingConfig
                    ? t('kb.mode.hybrid_hint')
                    : t('kb.embedding_not_configured')
                }
                onClick={() => setIndexMode('hybrid')}
                className={clsx(
                  'rounded-md px-2 py-0.5 transition-colors disabled:opacity-40',
                  indexMode === 'hybrid'
                    ? 'bg-primary text-on-primary font-medium'
                    : 'text-outline hover:text-on-surface',
                )}
              >
                {t('kb.mode.hybrid')}
              </button>
            </div>

            <select
              value={chunkPreset}
              onChange={(e) => setChunkPreset(e.target.value as ChunkPreset)}
              title={t('kb.chunk_preset.title')}
              className="bg-surface border-outline-variant/50 text-on-surface-variant rounded-lg border px-1.5 py-0.5 text-[10.5px] outline-none"
            >
              <option value="fine">{t('kb.chunk_preset.fine')}</option>
              <option value="balanced">{t('kb.chunk_preset.balanced')}</option>
              <option value="long">{t('kb.chunk_preset.long')}</option>
            </select>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.epub,.md,.markdown,.txt"
            multiple
            onChange={handleUpload}
            className="hidden"
          />

          {/* Tab A: Multi-File Drag & Drop */}
          {importTab === 'file' && (
            <div
              onDragOver={(e) => {
                e.preventDefault()
                if (!processing) setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                if (processing) return
                const dropped = [...e.dataTransfer.files]
                if (dropped.length > 0) void ingestFileQueue(dropped)
              }}
              className={clsx(
                'rounded-xl border border-dashed p-3 text-center transition-colors',
                dragOver
                  ? 'border-primary bg-primary-container/30'
                  : 'border-outline-variant/70 bg-surface',
              )}
            >
              <Button
                compact
                onClick={() => fileInputRef.current?.click()}
                disabled={processing}
                className="w-full"
              >
                <MdFileUpload size={16} />
                {processing ? t('kb.processing') : t('kb.upload_multi')}
              </Button>
              <div className="text-outline mt-1.5 text-[10.5px]">
                {t('kb.formats_hint')}
              </div>
            </div>
          )}

          {/* Tab B: 1-Click Import from Flow Library */}
          {importTab === 'library' && (
            <div className="bg-surface border-outline-variant/50 scroll max-h-44 space-y-1 overflow-y-auto rounded-xl border p-2">
              {!libraryBooks || libraryBooks.length === 0 ? (
                <div className="text-outline py-4 text-center text-[11px]">
                  {t('kb.library_empty')}
                </div>
              ) : (
                libraryBooks.map((book) => {
                  const clean = stripExt(book.name)
                  const alreadyInKb = kbs.some((k) => k.name === clean)
                  return (
                    <div
                      key={book.id}
                      className="hover:bg-on-surface/5 flex items-center justify-between gap-2 rounded-lg px-2 py-1.5"
                    >
                      <span
                        className="text-on-surface min-w-0 flex-1 truncate text-xs"
                        title={clean}
                      >
                        {clean}
                      </span>
                      <button
                        type="button"
                        disabled={processing}
                        onClick={() =>
                          void handleImportFromLibrary(book.id, book.name)
                        }
                        className={clsx(
                          'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors disabled:opacity-40',
                          alreadyInKb
                            ? 'bg-surface-variant text-on-surface-variant hover:text-primary'
                            : 'bg-primary text-on-primary',
                        )}
                      >
                        {alreadyInKb
                          ? t('kb.reimport_btn')
                          : t('kb.import_btn')}
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          )}

          {/* Tab C: Paste Reading Notes / Glossary */}
          {importTab === 'note' && (
            <div className="space-y-1.5">
              <div className="flex gap-1.5">
                <input
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder={t('kb.note.title_placeholder')}
                  className="bg-surface border-outline-variant/60 text-on-surface placeholder:text-outline/60 focus:border-primary min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                />
                <input
                  value={noteTags}
                  onChange={(e) => setNoteTags(e.target.value)}
                  placeholder={t('kb.note.tags_placeholder')}
                  className="bg-surface border-outline-variant/60 text-on-surface placeholder:text-outline/60 focus:border-primary w-24 rounded-lg border px-2 py-1.5 text-xs outline-none"
                />
              </div>
              <textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                rows={4}
                placeholder={t('kb.note.body_placeholder')}
                className="bg-surface border-outline-variant/60 text-on-surface placeholder:text-outline/60 focus:border-primary w-full resize-none rounded-lg border p-2 text-xs leading-relaxed outline-none"
              />
              <Button
                compact
                className="w-full"
                disabled={processing || !noteTitle.trim() || !noteText.trim()}
                onClick={handleIngestNote}
              >
                <MdNoteAdd size={15} />
                {t('kb.note.submit')}
              </Button>
            </div>
          )}

          {/* Live Progress + Cancel */}
          {(processing || progressMsg) && (
            <div className="bg-surface border-outline-variant/50 rounded-xl border p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="typescale-body-small text-on-surface truncate text-xs">
                  {progressMsg || t('kb.processing')}
                </span>
                {processing && (
                  <button
                    type="button"
                    onClick={cancelCurrentJob}
                    className="text-error hover:bg-error/10 inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                  >
                    <MdStop size={13} />
                    {t('kb.cancel_job')}
                  </button>
                )}
              </div>
              {progressTotal > 0 && (
                <div className="bg-surface-variant h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    className="bg-primary h-full rounded-full transition-all duration-200"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((progressCurrent / progressTotal) * 100),
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {statusError && (
            <div className="bg-error-container/50 text-error flex items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px]">
              <span>{statusError}</span>
              <button
                type="button"
                onClick={() => setStatusError('')}
                className="shrink-0 opacity-70 hover:opacity-100"
              >
                <MdClose size={13} />
              </button>
            </div>
          )}
        </div>

        {/* 3. Live RAG Retrieval Test Sandbox */}
        {kbs.length > 0 && (
          <div className="bg-surface1 border-outline-variant/50 space-y-2 rounded-xl border p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="typescale-label-small text-on-surface-variant font-medium">
                {t('kb.test.title')}
              </span>
              {testMode && (
                <span className="bg-primary-container/70 text-on-primary-container rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-medium">
                  {testMode === 'hybrid' ? 'WASM+BM25' : 'BM25'}
                </span>
              )}
            </div>
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                void handleRunRetrievalTest()
              }}
            >
              <div className="bg-surface border-outline-variant/60 focus-within:border-primary flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border px-2 py-1">
                <MdSearch size={14} className="text-outline shrink-0" />
                <input
                  value={testQuery}
                  onChange={(e) => setTestQuery(e.target.value)}
                  placeholder={t('kb.test.placeholder')}
                  className="text-on-surface placeholder:text-outline/60 min-w-0 flex-1 bg-transparent text-xs outline-none"
                />
                {testQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setTestQuery('')
                      setTestResults(null)
                      setTestMode(null)
                    }}
                    className="text-outline hover:text-on-surface"
                  >
                    <MdClear size={13} />
                  </button>
                )}
              </div>
              <Button compact disabled={testingRetrieval || !testQuery.trim()}>
                {t('kb.test.run')}
              </Button>
            </form>

            {testResults !== null && (
              <div className="scroll max-h-48 space-y-1.5 overflow-y-auto pt-1">
                {testResults.length === 0 ? (
                  <div className="text-outline py-2 text-center text-[11px]">
                    {t('kb.test.empty')}
                  </div>
                ) : (
                  testResults.map((hit, idx) => (
                    <div
                      key={hit.chunkId ?? idx}
                      className="bg-surface border-outline-variant/40 rounded-lg border p-2 text-[11px]"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-primary truncate font-medium">
                          {(hit.kbId && kbNameMap.get(hit.kbId)) || 'KB'} · p.
                          {hit.pageNumber ?? 1}
                        </span>
                        <span className="text-outline shrink-0 font-mono text-[10px]">
                          {Math.round(hit.similarity * 100)}%
                        </span>
                      </div>
                      <div className="text-on-surface-variant line-clamp-3 leading-relaxed">
                        {hit.text}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* 4. Custom KBs Header, Tag Group Filters & Batch Controls */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="typescale-label-medium text-on-surface font-medium">
              {t('kb.my_kbs')} ({kbs.length})
            </span>
            {kbs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectMode(!selectMode)
                  if (selectMode) deselectAll()
                }}
                className="text-primary text-[11px] font-medium hover:underline"
              >
                {selectMode ? t('kb.close') : t('kb.batch_select')}
              </button>
            )}
          </div>

          {/* Tag Filter Bar */}
          {allTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveTag('')}
                className={clsx(
                  'rounded-full px-2 py-0.5 text-[10.5px] transition-colors',
                  activeTag === ''
                    ? 'bg-primary text-on-primary font-medium'
                    : 'bg-surface1 text-outline hover:text-on-surface',
                )}
              >
                {t('dictionary.all_letters')}
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() =>
                    setActiveTag((prev) => (prev === tag ? '' : tag))
                  }
                  className={clsx(
                    'inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10.5px] transition-colors',
                    activeTag === tag
                      ? 'bg-primary text-on-primary font-medium'
                      : 'bg-surface1 text-on-surface-variant hover:text-on-surface',
                  )}
                >
                  <MdLabelOutline size={11} />
                  <span>{tag}</span>
                </button>
              ))}
              {activeTag && (
                <div className="ml-auto flex items-center gap-1 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => toggleGroupByTag(true)}
                    className="text-primary hover:underline"
                  >
                    {t('kb.batch_enable')}
                  </button>
                  <span className="text-outline">/</span>
                  <button
                    type="button"
                    onClick={() => toggleGroupByTag(false)}
                    className="text-outline hover:text-on-surface hover:underline"
                  >
                    {t('kb.batch_disable')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Batch Toolbar */}
          {selectMode && (
            <div className="bg-surface-variant/80 flex flex-wrap items-center gap-1 rounded-xl px-2.5 py-1.5">
              <span className="typescale-body-small text-on-surface-variant mr-1 font-medium">
                {t('kb.batch_count').replace(
                  '{n}',
                  selectedIds.size.toString(),
                )}
              </span>
              <button
                type="button"
                onClick={selectAll}
                className="text-on-surface-variant hover:text-on-surface rounded p-1"
                title={t('kb.batch_select_all')}
              >
                <MdSelectAll size={16} />
              </button>
              <button
                type="button"
                onClick={deselectAll}
                className="text-on-surface-variant hover:text-on-surface rounded p-1"
                title={t('kb.batch_deselect_all')}
              >
                <MdClear size={16} />
              </button>
              <span className="text-outline-variant mx-0.5">|</span>
              <button
                type="button"
                onClick={() => batchToggle(true)}
                disabled={selectedIds.size === 0}
                className="typescale-body-small text-on-surface-variant disabled:text-outline/30 hover:text-on-surface rounded px-1.5 py-0.5"
              >
                {t('kb.batch_enable')}
              </button>
              <button
                type="button"
                onClick={() => batchToggle(false)}
                disabled={selectedIds.size === 0}
                className="typescale-body-small text-on-surface-variant disabled:text-outline/30 hover:text-on-surface rounded px-1.5 py-0.5"
              >
                {t('kb.batch_disable')}
              </button>
              <button
                type="button"
                onClick={batchDelete}
                disabled={selectedIds.size === 0}
                className="typescale-body-small text-error disabled:text-outline/30 rounded px-1.5 py-0.5 hover:underline"
              >
                {t('kb.batch_delete')}
              </button>
            </div>
          )}

          {/* Empty State */}
          {visibleKbs.length === 0 && !processing && (
            <div className="text-outline flex flex-col items-center py-5 text-center">
              <MdLibraryBooks size={26} className="mb-1 opacity-40" />
              <div className="typescale-body-small text-xs">
                {t('kb.empty')}
              </div>
            </div>
          )}

          {/* KB List */}
          <div className="space-y-1.5">
            {visibleKbs.map((kb) => {
              const isVector =
                (kb.meta?.dimension ?? 0) > 0 || kb.meta?.indexMode === 'hybrid'
              const formatLabel = (kb.meta?.sourceFormat ?? 'pdf').toUpperCase()
              const kbTags = kb.tags ?? kb.meta?.tags ?? []

              return (
                <div
                  key={kb.id}
                  className={clsx(
                    'group rounded-xl border px-2.5 py-2 transition-colors',
                    kb.enabled
                      ? 'bg-surface1 border-primary/30'
                      : 'bg-surface border-outline-variant/40 opacity-75',
                  )}
                >
                  <div className="flex items-center gap-2">
                    {selectMode ? (
                      <input
                        type="checkbox"
                        checked={selectedIds.has(kb.id)}
                        onChange={() => toggleSelect(kb.id)}
                        className="accent-primary shrink-0"
                      />
                    ) : (
                      <input
                        type="checkbox"
                        checked={kb.enabled}
                        onChange={() => handleToggle(kb)}
                        className="accent-primary shrink-0"
                      />
                    )}

                    <div className="min-w-0 flex-1">
                      {editingId === kb.id ? (
                        <input
                          ref={editInputRef}
                          className="typescale-body-medium text-on-surface border-primary w-full border-b bg-transparent text-xs outline-none"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onBlur={() => commitRename(kb.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename(kb.id)
                            if (e.key === 'Escape') setEditingId(null)
                          }}
                        />
                      ) : (
                        <div
                          className="text-on-surface cursor-pointer truncate text-xs font-medium"
                          onDoubleClick={() => startRename(kb)}
                          title={`${kb.name} (${t('kb.rename')})`}
                        >
                          {kb.name}
                        </div>
                      )}

                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="bg-surface-variant text-on-surface-variant rounded px-1 py-0.5 font-mono text-[9.5px]">
                          {formatLabel}
                        </span>
                        <span
                          className={clsx(
                            'rounded px-1 py-0.5 text-[9.5px] font-medium',
                            isVector
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                              : 'bg-surface-variant text-outline',
                          )}
                        >
                          {isVector
                            ? t('kb.badge.vector')
                            : t('kb.badge.keyword')}
                        </span>
                        <span className="text-outline font-mono text-[10px]">
                          {kb.chunkCount} chunks
                        </span>
                        {kbTags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="bg-primary-container/60 text-on-primary-container rounded-full px-1.5 py-0.5 text-[9.5px]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {!isVector && embeddingConfig && (
                        <button
                          type="button"
                          disabled={processing}
                          onClick={() => void handleUpgradeKB(kb)}
                          className="text-primary hover:bg-primary/10 rounded-md p-1 transition-colors disabled:opacity-40"
                          title={t('kb.upgrade_vector')}
                        >
                          <MdBolt size={16} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDetailKb(kb)}
                        className="text-outline hover:text-on-surface rounded-md p-1 transition-colors"
                        title={t('kb.detail')}
                      >
                        <MdInfoOutline size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(kb)}
                        className="text-outline hover:text-error rounded-md p-1 transition-colors"
                        title={t('kb.delete')}
                      >
                        <MdDelete size={16} />
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* 5. Compact Storage & Context Budget Card */}
        <div className="bg-surface1 border-outline-variant/40 space-y-2.5 rounded-xl border p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className={clsx(
                  'h-2 w-2 shrink-0 rounded-full',
                  storagePath ? 'bg-emerald-500' : 'bg-primary',
                )}
              />
              <span className="text-on-surface truncate text-[11.5px] font-medium">
                {storagePath
                  ? `SQLite · ${storagePath}`
                  : t('kb.storage_idb_ready')}
              </span>
            </div>
            {needsReconnect ? (
              <button
                type="button"
                onClick={handleReconnect}
                className="text-primary shrink-0 text-[11px] font-medium hover:underline"
              >
                {t('kb.reconnect')}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSelectFolder}
                className="text-primary inline-flex shrink-0 items-center gap-0.5 text-[11px] hover:underline"
              >
                <MdFolder size={13} />
                {storagePath ? t('kb.change_folder') : t('kb.bind_folder')}
              </button>
            )}
          </div>

          <div className="border-outline-variant/30 space-y-1 border-t pt-2">
            <div className="flex items-center justify-between">
              <label className="text-on-surface-variant text-[11px]">
                {t('kb.context_length')}
              </label>
              <span className="bg-primary-container/70 text-on-primary-container rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium">
                {config.ragContextLength ?? 1000}
              </span>
            </div>
            <input
              type="range"
              min={200}
              max={5000}
              step={100}
              value={config.ragContextLength ?? 1000}
              onChange={(e) =>
                setConfig({
                  ...config,
                  ragContextLength: Number(e.target.value),
                })
              }
              className="accent-primary w-full cursor-pointer"
            />
          </div>
        </div>

        {detailKb && (
          <KBDetailModal
            kb={detailKb}
            onClose={() => setDetailKb(null)}
            onChanged={async () => {
              const updated = await refreshKBs()
              const fresh = updated.find((item) => item.id === detailKb.id)
              if (fresh) setDetailKb(fresh)
            }}
          />
        )}
      </Pane>
    </PaneView>
  )
}

export default KBView
