import { Overlay } from '@literal-ui/core'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  MdAdd,
  MdBolt,
  MdCheck,
  MdClose,
  MdDeleteOutline,
  MdEdit,
  MdExpandLess,
  MdExpandMore,
  MdLabelOutline,
  MdStop,
} from 'react-icons/md'

import { useAIConfig, useTranslation } from '@flow/reader/hooks'

import { resolveEmbeddingProviderConfig } from '../aiConfig'
import {
  getChunkPreviews,
  getKB,
  searchChunkPreviews,
} from '../knowledgeBase/db'
import type {
  KBChunkPreview,
  KBMeta,
  KnowledgeBase,
} from '../knowledgeBase/types'
import { scale } from '../platform'
import { testEmbedding } from '../utils/aiTest'
import {
  deleteChunk,
  ingestDocument,
  updateChunkText,
  updateKBTags,
  upgradeKBToVector,
} from '../utils/rag'

import { Button, IconButton } from './Button'

const SUGGESTED_TAGS = ['精神分析', '拉康', '欧陆哲学', '临床案例', '读书笔记']

interface KBDetailModalProps {
  kb: KnowledgeBase
  onClose: () => void
  onChanged: () => void | Promise<void>
}

export const KBDetailModal: React.FC<KBDetailModalProps> = ({
  kb,
  onClose,
  onChanged,
}) => {
  const [config] = useAIConfig()
  const t = useTranslation()
  const embeddingConfig = resolveEmbeddingProviderConfig(config)

  const [meta, setMeta] = useState<KBMeta | undefined>(kb.meta)
  const [tags, setTags] = useState<string[]>(kb.tags ?? kb.meta?.tags ?? [])
  const [tagDraft, setTagDraft] = useState('')
  const [chunkCount, setChunkCount] = useState(kb.chunkCount)
  const [previews, setPreviews] = useState<KBChunkPreview[]>([])
  const [loadingPreviews, setLoadingPreviews] = useState(true)
  const [query, setQuery] = useState('')

  // Chunk expand / inline edit
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editingChunkId, setEditingChunkId] = useState<string | null>(null)
  const [editingChunkText, setEditingChunkText] = useState('')

  // Processing state
  const [processing, setProcessing] = useState(false)
  const [progressMsg, setProgressMsg] = useState('')
  const [progressCurrent, setProgressCurrent] = useState(0)
  const [progressTotal, setProgressTotal] = useState(0)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const mounted = useRef(true)
  const fileRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  const loadPreviews = async (text = query) => {
    const rows = text.trim()
      ? await searchChunkPreviews(kb.id, text, 60)
      : await getChunkPreviews(kb.id, 120)
    if (mounted.current) setPreviews(rows)
  }

  useEffect(() => {
    mounted.current = true
    setLoadingPreviews(true)
    getKB(kb.id)
      .then((fresh) => {
        if (!mounted.current || !fresh) return
        setMeta(fresh.meta)
        setTags(fresh.tags ?? fresh.meta?.tags ?? [])
        setChunkCount(fresh.chunkCount)
      })
      .catch(() => undefined)

    return () => {
      mounted.current = false
    }
  }, [kb.id])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setLoadingPreviews(true)
      const text = query.trim()
      const request = text
        ? searchChunkPreviews(kb.id, text, 60)
        : getChunkPreviews(kb.id, 120)
      request
        .then((rows) => {
          if (mounted.current) setPreviews(rows)
        })
        .catch(() => undefined)
        .finally(() => {
          if (mounted.current) setLoadingPreviews(false)
        })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [query, kb.id])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || processing) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [onClose, processing])

  const commitTags = async (next: string[]) => {
    const clean = [...new Set(next.map((s) => s.trim()).filter(Boolean))]
    setTags(clean)
    await updateKBTags(kb.id, clean)
    await onChanged()
  }

  const handleAddTag = async (raw: string) => {
    const val = raw.trim()
    if (!val || tags.includes(val)) {
      setTagDraft('')
      return
    }
    setTagDraft('')
    await commitTags([...tags, val])
  }

  const handleRemoveTag = async (tag: string) => {
    await commitTags(tags.filter((x) => x !== tag))
  }

  const handleUpgradeVector = async () => {
    if (!embeddingConfig) {
      setError(t('kb.embedding_not_configured'))
      return
    }
    setError('')
    setSuccess('')
    setProcessing(true)
    setProgressMsg(t('kb.testing_embedding'))
    const abort = new AbortController()
    abortRef.current = abort

    try {
      const test = await testEmbedding(embeddingConfig)
      if (!test.ok) {
        setError(
          t('kb.embedding_unavailable').replace(
            '{error}',
            test.error || 'unknown error',
          ),
        )
        return
      }

      const fresh = await upgradeKBToVector(kb.id, embeddingConfig, {
        signal: abort.signal,
        onProgress: (p) => {
          if (!mounted.current) return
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
      })
      if (!mounted.current) return
      setMeta(fresh.meta)
      await onChanged()
      setSuccess(t('kb.upgrade_success'))
    } catch (err) {
      if (!mounted.current) return
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError(t('kb.cancelled'))
      } else {
        setError(err instanceof Error ? err.message : t('kb.reindex.failed'))
      }
    } finally {
      abortRef.current = null
      if (mounted.current) {
        setProcessing(false)
        setProgressMsg('')
        setProgressCurrent(0)
        setProgressTotal(0)
      }
    }
  }

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setError('')
    setSuccess('')

    if (!confirm(t('kb.reindex.confirm').replace('{name}', kb.name))) {
      return
    }

    setProcessing(true)
    setProgressCurrent(0)
    setProgressTotal(0)
    const abort = new AbortController()
    abortRef.current = abort

    try {
      let useEmbedding = embeddingConfig
      if (useEmbedding) {
        setProgressMsg(t('kb.testing_embedding'))
        const test = await testEmbedding(useEmbedding)
        if (!test.ok) {
          useEmbedding = null
        }
      }

      await ingestDocument(file, kb.name, useEmbedding, {
        replaceKbId: kb.id,
        indexMode: useEmbedding ? 'hybrid' : 'keyword',
        tags,
        signal: abort.signal,
        onProgress: (progress) => {
          if (!mounted.current) return
          setProgressCurrent(progress.current)
          setProgressTotal(progress.total)
          if (progress.phase === 'parsing') {
            setProgressMsg(
              progress.total > 0
                ? t('kb.parsing_progress')
                    .replace('{current}', String(progress.current))
                    .replace('{total}', String(progress.total))
                : t('kb.parsing'),
            )
          } else if (progress.phase === 'embedding') {
            setProgressMsg(
              t('kb.embedding')
                .replace('{{current}}', String(progress.current))
                .replace('{{total}}', String(progress.total)),
            )
          } else {
            setProgressMsg(t('kb.saving'))
          }
        },
      })

      if (!mounted.current) return
      const fresh = await getKB(kb.id)
      setMeta(fresh?.meta)
      if (fresh) setChunkCount(fresh.chunkCount)
      await loadPreviews(query)
      await onChanged()
      setSuccess(t('kb.reindex.success'))
    } catch (err) {
      if (!mounted.current) return
      const fresh = await getKB(kb.id).catch(() => null)
      setMeta(fresh?.meta)
      await loadPreviews(query).catch(() => undefined)
      setError(
        `${t('kb.reindex.failed')} ${
          err instanceof Error ? err.message : ''
        }`.trim(),
      )
    } finally {
      abortRef.current = null
      if (mounted.current) {
        setProcessing(false)
        setProgressMsg('')
        setProgressCurrent(0)
        setProgressTotal(0)
      }
    }
  }

  const handleSaveChunkEdit = async (chunkId: string) => {
    const trimmed = editingChunkText.trim()
    if (!trimmed) return
    await updateChunkText(kb.id, chunkId, trimmed)
    setPreviews((prev) =>
      prev.map((c) => (c.id === chunkId ? { ...c, text: trimmed } : c)),
    )
    setEditingChunkId(null)
    await onChanged()
  }

  const handleDeleteChunk = async (chunkId: string) => {
    await deleteChunk(kb.id, chunkId)
    setPreviews((prev) => prev.filter((c) => c.id !== chunkId))
    setChunkCount((n) => Math.max(0, n - 1))
    await onChanged()
  }

  const modeLabel = (mode: KBMeta['chunkingMode']) => {
    switch (mode) {
      case 'dictionary_entry':
        return t('kb.meta.mode.dictionary_entry')
      case 'markdown_heading':
        return t('kb.meta.mode.markdown_heading')
      case 'epub_chapter':
        return t('kb.meta.mode.epub_chapter')
      case 'paragraph':
        return t('kb.meta.mode.paragraph')
      default:
        return t('kb.meta.mode.mechanical')
    }
  }

  const isVector = (meta?.dimension ?? 0) > 0 || meta?.indexMode === 'hybrid'

  return (
    <>
      <Overlay
        className="!z-[50] !bg-black/40 backdrop-blur-[1px]"
        onMouseDown={() => {
          if (!processing) onClose()
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('kb.detail.title')}
        className="bg-surface text-on-surface-variant border-outline-variant/60 shadow-4 fixed left-1/2 top-1/2 z-[50] flex h-[min(86vh,46rem)] w-[min(calc(100vw-1.5rem),50rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="border-outline-variant/50 bg-surface1 flex items-center gap-2 border-b px-4 py-3">
          <span className="typescale-title-medium text-on-surface min-w-0 flex-1 truncate font-semibold">
            {kb.name}
          </span>
          <span
            className={clsx(
              'rounded-full px-2 py-0.5 text-[11px] font-medium',
              isVector
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'bg-surface-variant text-outline',
            )}
          >
            {isVector ? t('kb.badge.vector') : t('kb.badge.keyword')}
          </span>
          <IconButton
            title={t('kb.close')}
            Icon={MdClose}
            size={scale(20, 22)}
            disabled={processing}
            onClick={onClose}
          />
        </div>

        <div className="scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
          {/* Metadata Grid */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <MetaRow
              label={t('kb.meta.source_format')}
              value={(meta?.sourceFormat ?? 'pdf').toUpperCase()}
            />
            <MetaRow
              label={t('kb.meta.chunking_mode')}
              value={meta ? modeLabel(meta.chunkingMode) : '—'}
            />
            <MetaRow
              label={t('kb.meta.embedding_model')}
              value={meta?.embeddingModel || t('kb.badge.keyword')}
            />
            <MetaRow
              label={t('kb.meta.dimension')}
              value={meta && meta.dimension > 0 ? String(meta.dimension) : '—'}
            />
            <MetaRow label={t('kb.chunks.title')} value={String(chunkCount)} />
            <MetaRow
              label={t('kb.meta.failed_chunks')}
              value={meta ? String(meta.failedChunks) : '0'}
            />
            <MetaRow
              label={t('kb.meta.updated_at')}
              value={
                meta?.updatedAt
                  ? new Date(meta.updatedAt).toLocaleDateString()
                  : '—'
              }
            />
            <MetaRow
              label={t('kb.meta.chunk_size')}
              value={meta?.chunkSize ? `${meta.chunkSize}` : '800'}
            />
          </div>

          {/* Tag Group Editor */}
          <div className="bg-surface1 border-outline-variant/40 space-y-2 rounded-xl border p-3">
            <div className="text-on-surface flex items-center gap-1.5 text-xs font-medium">
              <MdLabelOutline size={15} className="text-primary" />
              <span>{t('kb.tags.title')}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="bg-primary-container text-on-primary-container inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium"
                >
                  <span>{tag}</span>
                  <button
                    type="button"
                    onClick={() => void handleRemoveTag(tag)}
                    className="opacity-70 hover:opacity-100"
                  >
                    <MdClose size={12} />
                  </button>
                </span>
              ))}
              <form
                className="inline-flex items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleAddTag(tagDraft)
                }}
              >
                <input
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  placeholder={t('kb.tags.add_placeholder')}
                  className="bg-surface border-outline-variant/60 text-on-surface focus:border-primary w-28 rounded-full border px-2.5 py-0.5 text-xs outline-none"
                />
                <button
                  type="submit"
                  disabled={!tagDraft.trim()}
                  className="bg-primary text-on-primary rounded-full p-1 disabled:opacity-40"
                >
                  <MdAdd size={13} />
                </button>
              </form>
            </div>
            <div className="flex flex-wrap gap-1">
              {SUGGESTED_TAGS.filter((s) => !tags.includes(s)).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void handleAddTag(s)}
                  className="bg-surface border-outline-variant/50 text-outline hover:border-primary/50 hover:text-on-surface rounded-full border px-2 py-0.5 text-[10.5px] transition-colors"
                >
                  + {s}
                </button>
              ))}
            </div>
          </div>

          {/* Actions: Upgrade to Vector + Re-index */}
          <div className="flex flex-wrap items-center gap-2">
            {!isVector && (
              <Button
                compact
                disabled={processing || !embeddingConfig}
                onClick={() => void handleUpgradeVector()}
              >
                <MdBolt size={15} />
                {t('kb.upgrade_vector')}
              </Button>
            )}
            <Button
              compact
              variant="secondary"
              disabled={processing}
              onClick={() => fileRef.current?.click()}
            >
              {t('kb.reindex')}
            </Button>
            <span className="text-outline text-xs">
              {t('kb.reindex.select_file')}
            </span>
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.epub,.md,.markdown,.txt"
              className="hidden"
              onChange={handleFile}
            />
          </div>

          {(processing || progressMsg) && (
            <div className="bg-surface1 border-outline-variant/50 rounded-xl border p-2.5">
              <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                <span className="text-on-surface">
                  {progressMsg || t('kb.processing')}
                </span>
                {processing && (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="text-error inline-flex items-center gap-0.5 font-medium"
                  >
                    <MdStop size={14} />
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
                        (progressCurrent / progressTotal) * 100,
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {error && <div className="text-error text-xs">{error}</div>}
          {success && (
            <div className="text-xs text-emerald-600 dark:text-emerald-400">
              {success}
            </div>
          )}

          {/* Chunk Inspector & Inline Editor */}
          <div className="border-outline-variant/40 border-t pt-3">
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              <span className="typescale-label-medium text-on-surface font-medium">
                {t('kb.chunks.title')}
              </span>
              <span className="text-outline text-xs">
                {t('kb.chunks.count').replace('{n}', String(chunkCount))}
              </span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('kb.chunks.search')}
                className="bg-surface1 border-outline-variant/60 text-on-surface focus:border-primary ml-auto w-56 rounded-lg border px-2.5 py-1 text-xs outline-none"
              />
            </div>

            {loadingPreviews ? (
              <div className="text-outline py-6 text-center text-xs">
                {t('kb.processing')}
              </div>
            ) : previews.length === 0 ? (
              <div className="text-outline py-6 text-center text-xs">
                {t('kb.chunks.empty')}
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  {previews.map((preview) => {
                    const expanded = expandedId === preview.id
                    const editing = editingChunkId === preview.id
                    return (
                      <div
                        key={preview.id}
                        className="bg-surface1 border-outline-variant/40 rounded-xl border p-2.5"
                      >
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedId(expanded ? null : preview.id)
                            }
                            className="text-on-surface-variant hover:text-primary inline-flex items-center gap-1 text-[11px] font-medium"
                          >
                            {expanded ? (
                              <MdExpandLess size={15} />
                            ) : (
                              <MdExpandMore size={15} />
                            )}
                            <span>
                              p. {preview.pageNumber} · {preview.text.length}{' '}
                              chars
                            </span>
                          </button>

                          <div className="flex items-center gap-1">
                            {editing ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleSaveChunkEdit(preview.id)
                                  }
                                  className="hover:bg-on-surface/5 rounded p-1 text-emerald-600 dark:text-emerald-400"
                                  title={t('menu.save_note')}
                                >
                                  <MdCheck size={15} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingChunkId(null)}
                                  className="text-outline hover:bg-on-surface/5 rounded p-1"
                                  title={t('home.cancel')}
                                >
                                  <MdClose size={15} />
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setExpandedId(preview.id)
                                    setEditingChunkId(preview.id)
                                    setEditingChunkText(preview.text)
                                  }}
                                  className="text-outline hover:text-on-surface rounded p-1"
                                  title={t('kb.chunk.edit')}
                                >
                                  <MdEdit size={14} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleDeleteChunk(preview.id)
                                  }
                                  className="text-outline hover:text-error rounded p-1"
                                  title={t('kb.delete')}
                                >
                                  <MdDeleteOutline size={15} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {editing ? (
                          <textarea
                            value={editingChunkText}
                            onChange={(e) =>
                              setEditingChunkText(e.target.value)
                            }
                            rows={6}
                            className="bg-surface border-primary text-on-surface w-full rounded-lg border p-2 text-xs leading-relaxed outline-none"
                          />
                        ) : (
                          <div
                            onClick={() =>
                              setExpandedId(expanded ? null : preview.id)
                            }
                            className={clsx(
                              'text-on-surface cursor-pointer select-text whitespace-pre-wrap text-xs leading-relaxed',
                              !expanded && 'line-clamp-3',
                            )}
                          >
                            {preview.text}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                <div className="text-outline mt-2.5 text-center text-[11px]">
                  {t('kb.chunks.showing')
                    .replace('{shown}', String(previews.length))
                    .replace('{total}', String(chunkCount))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

const MetaRow: React.FC<{ label: string; value: string }> = ({
  label,
  value,
}) => (
  <div className="bg-surface1 border-outline-variant/40 rounded-lg border px-2.5 py-1.5">
    <div className="text-outline text-[10px]">{label}</div>
    <div className="text-on-surface truncate text-xs font-medium">{value}</div>
  </div>
)
