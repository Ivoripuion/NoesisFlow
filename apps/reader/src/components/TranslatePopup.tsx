import clsx from 'clsx'
import { useRouter } from 'next/router'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MdAutoAwesome,
  MdBookmarkAdd,
  MdCheck,
  MdClose,
  MdContentCopy,
  MdDragIndicator,
  MdLibraryBooks,
  MdMenuBook,
  MdOpenInNew,
  MdPushPin,
  MdQuestionAnswer,
  MdRefresh,
  MdStar,
  MdStarBorder,
  MdStop,
  MdTranslate,
} from 'react-icons/md'

import {
  getEnabledPresetDictIds,
  resolveChatProvider,
  toChatProviderConfig,
} from '../aiConfig'
import {
  useAIConfig,
  useDictionaryJump,
  useSetAction,
  useTranslation,
} from '../hooks'
import { scale } from '../platform'
import { resolveSystemPrompt } from '../promptPresets'
import { isVocabSaved, saveVocabItem } from '../utils/exportNotes'
import {
  DictEntry,
  formatDictContextForAI,
  formatEntryTermsLine,
  InferredDomainResult,
  inferReadingDomain,
  loadCustomDictionaryIndexes,
  loadPresetDictionaries,
  loadPresetDictionary,
  PresetDictionaryIndex,
  scanTermsInIndexes,
  searchInIndexes,
} from '../utils/presetDicts'

import { IconButton } from './Button'
import { Markdown } from './Markdown'

export type SelectionAIMode = 'translate' | 'explain' | 'dictionary'
type AIStreamMode = 'translate' | 'explain'

interface AIStreamSlot {
  text: string
  loading: boolean
  error: string
  ragCount: number
  started: boolean
}

const createEmptySlot = (): AIStreamSlot => ({
  text: '',
  loading: false,
  error: '',
  ragCount: 0,
  started: false,
})

interface TranslatePopupProps {
  text: string
  anchorRect: DOMRect
  containerRect: DOMRect
  viewRect: DOMRect
  initialMode?: SelectionAIMode
  bookTitle?: string
  /** Surrounding page/chapter excerpt used for zero-latency domain disambiguation */
  surroundingText?: string
  /** Optional ePub iframe document so clicking inside the book dismisses unpinned popups */
  extraOutsideTarget?: Document | null
  onSaveAsNote?: (content: string) => void
  onAskBook?: (quote: string) => void
  onClose: () => void
}

export const TranslatePopup: React.FC<TranslatePopupProps> = ({
  text,
  anchorRect,
  containerRect,
  viewRect,
  initialMode = 'translate',
  bookTitle,
  surroundingText,
  extraOutsideTarget,
  onSaveAsNote,
  onAskBook,
  onClose,
}) => {
  const [config] = useAIConfig()
  const { locale } = useRouter()
  const isZhLocale = !locale || locale.startsWith('zh')
  const t = useTranslation('menu')
  const setAction = useSetAction()
  const [, setDictionaryJump] = useDictionaryJump()

  const [mode, setMode] = useState<SelectionAIMode>(initialMode)
  const [slots, setSlots] = useState<Record<AIStreamMode, AIStreamSlot>>(
    () => ({
      translate: createEmptySlot(),
      explain: createEmptySlot(),
    }),
  )
  const [copied, setCopied] = useState(false)
  const [savedNote, setSavedNote] = useState(false)
  const [savedVocab, setSavedVocab] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(
    null,
  )

  // Offline Preset Dictionaries state (Evans Lacanian + Bunnin/Yu Western Philosophy)
  const [dictIndexes, setDictIndexes] = useState<PresetDictionaryIndex[]>([])
  const [dictMatches, setDictMatches] = useState<DictEntry[]>([])
  const [activeDictEntry, setActiveDictEntry] = useState<DictEntry | null>(null)
  const [inferredDomain, setInferredDomain] =
    useState<InferredDomainResult | null>(null)
  const [showEnOriginal, setShowEnOriginal] = useState(false)
  const [dictLoading, setDictLoading] = useState(true)

  const popupRef = useRef<HTMLDivElement>(null)
  const abortMapRef = useRef<Record<AIStreamMode, AbortController | null>>({
    translate: null,
    explain: null,
  })
  const rafMapRef = useRef<Record<AIStreamMode, number | null>>({
    translate: null,
    explain: null,
  })
  const startedModesRef = useRef<Set<AIStreamMode>>(new Set())
  const latestInputsRef = useRef({
    text,
    config,
    bookTitle,
    surroundingText,
  })
  latestInputsRef.current = { text, config, bookTitle, surroundingText }

  const userPickedDictRef = useRef(false)
  const dragOriginRef = useRef<{
    mouseX: number
    mouseY: number
    startLeft: number
    startTop: number
  } | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const [width, setWidth] = useState(390)
  const [height, setHeight] = useState(250)

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }
  }, [])

  const activeSlot: AIStreamSlot | null =
    mode === 'dictionary' ? null : slots[mode]
  const resultText = activeSlot?.text ?? ''
  const loading = activeSlot?.loading ?? false
  const error = activeSlot?.error ?? ''
  const ragCount = activeSlot?.ragCount ?? 0

  // Dismiss on Escape always; dismiss on outside mousedown ONLY when unpinned
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    const onOutsideMouseDown = (e: MouseEvent) => {
      if (pinned) return
      const target = e.target as HTMLElement | null
      if (!target) return
      if (
        popupRef.current?.contains(target) ||
        target.closest('[data-selection-popup="true"]')
      ) {
        return
      }
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onOutsideMouseDown)
    if (extraOutsideTarget && extraOutsideTarget !== document) {
      extraOutsideTarget.addEventListener('keydown', onKeyDown)
      extraOutsideTarget.addEventListener('mousedown', onOutsideMouseDown)
    }
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onOutsideMouseDown)
      if (extraOutsideTarget && extraOutsideTarget !== document) {
        extraOutsideTarget.removeEventListener('keydown', onKeyDown)
        extraOutsideTarget.removeEventListener('mousedown', onOutsideMouseDown)
      }
    }
  }, [pinned, onClose, extraOutsideTarget])

  // Progressive offline dictionary lookup with context-aware scholarly disambiguation
  useEffect(() => {
    let cancelled = false
    setDictLoading(true)
    setShowEnOriginal(false)
    userPickedDictRef.current = false

    const domainInput = {
      systemPromptPreset: config.systemPromptPreset,
      bookTitle,
      surroundingText,
      queryText: text,
    }

    const applyIndexes = (indexes: PresetDictionaryIndex[]) => {
      if (cancelled) return
      setDictIndexes(indexes)
      const inferred = inferReadingDomain(domainInput, indexes)
      setInferredDomain(inferred)

      let matches = scanTermsInIndexes(indexes, text, 6, inferred)
      if (matches.length === 0 && text.trim().length <= 44) {
        matches = searchInIndexes(indexes, text.trim(), undefined, 5).map(
          (h) => h.entry,
        )
      }
      setDictMatches(matches)
      setActiveDictEntry((prev) => {
        if (
          userPickedDictRef.current &&
          prev &&
          matches.some((m) => m.uid === prev.uid)
        ) {
          return prev
        }
        return matches[0] ?? null
      })
    }

    const loaded: PresetDictionaryIndex[] = []
    Promise.all([
      loadPresetDictionary('lacan-evans').catch(() => null),
      loadCustomDictionaryIndexes().catch(() => []),
    ])
      .then(([lacanIdx, customIdxs]) => {
        if (lacanIdx) loaded.push(lacanIdx)
        if (customIdxs.length > 0) loaded.push(...customIdxs)
        applyIndexes([...loaded])
        if (!cancelled) setDictLoading(false)
        return loadPresetDictionary('western-phil')
      })
      .then((philIdx) => {
        loaded.push(philIdx)
        applyIndexes([...loaded])
      })
      .catch(() => {
        if (!cancelled) setDictLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [text, bookTitle, surroundingText, config.systemPromptPreset])

  useEffect(() => {
    let cancelled = false
    if (!activeDictEntry) {
      setSavedVocab(false)
      return
    }
    isVocabSaved(activeDictEntry.zh, activeDictEntry.dictTitle)
      .then((saved) => {
        if (!cancelled) setSavedVocab(saved)
      })
      .catch(() => {
        if (!cancelled) setSavedVocab(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeDictEntry])

  const stopModeStream = useCallback((targetMode: AIStreamMode) => {
    const rafId = rafMapRef.current[targetMode]
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafMapRef.current[targetMode] = null
    }
    const ctrl = abortMapRef.current[targetMode]
    if (ctrl) {
      abortMapRef.current[targetMode] = null
      ctrl.abort()
    }
    setSlots((prev) =>
      prev[targetMode].loading
        ? { ...prev, [targetMode]: { ...prev[targetMode], loading: false } }
        : prev,
    )
  }, [])

  // Launch an independent streaming job for `translate` or `explain`.
  // Switching to Dictionary or the other AI tab keeps this stream alive & cached!
  const runStreamForMode = useCallback(
    (targetMode: AIStreamMode, force = false) => {
      if (!force && startedModesRef.current.has(targetMode)) {
        return
      }

      const {
        text: curText,
        config: curConfig,
        bookTitle: curBookTitle,
        surroundingText: curSurrounding,
      } = latestInputsRef.current

      // Abort any previous stream ONLY for this specific tab
      const prevRaf = rafMapRef.current[targetMode]
      if (prevRaf !== null) {
        cancelAnimationFrame(prevRaf)
        rafMapRef.current[targetMode] = null
      }
      abortMapRef.current[targetMode]?.abort()
      abortMapRef.current[targetMode] = null

      const provider = resolveChatProvider(curConfig)
      if (!provider) {
        startedModesRef.current.add(targetMode)
        setSlots((prev) => ({
          ...prev,
          [targetMode]: {
            text: '',
            loading: false,
            error: 'AI configuration is incomplete',
            ragCount: 0,
            started: true,
          },
        }))
        return
      }

      const chatConfig = toChatProviderConfig(provider)
      const abort = new AbortController()
      abortMapRef.current[targetMode] = abort
      startedModesRef.current.add(targetMode)
      let accumulated = ''

      setSavedNote(false)
      setSlots((prev) => ({
        ...prev,
        [targetMode]: {
          text: '',
          loading: true,
          error: '',
          ragCount: 0,
          started: true,
        },
      }))

      const flush = () => {
        rafMapRef.current[targetMode] = null
        if (abortMapRef.current[targetMode] !== abort) return
        setSlots((prev) => ({
          ...prev,
          [targetMode]: { ...prev[targetMode], text: accumulated },
        }))
      }

      const scheduleFlush = (chunk: string) => {
        if (abortMapRef.current[targetMode] !== abort) return
        accumulated += chunk
        if (rafMapRef.current[targetMode] === null) {
          rafMapRef.current[targetMode] = requestAnimationFrame(flush)
        }
      }

      void (async () => {
        try {
          const [
            { translateTextStream, explainTextStream },
            { searchKBWithConfig },
            { buildContext },
          ] = await Promise.all([
            import('../utils/translate'),
            import('../bookAI/kbSearch'),
            import('../utils/rag'),
          ])

          const enabledDictIds = getEnabledPresetDictIds(curConfig)
          const [ragResults, dictBundle] = await Promise.all([
            searchKBWithConfig(curText, curConfig),
            enabledDictIds.length > 0
              ? loadPresetDictionaries(enabledDictIds)
                  .then((indexes) => {
                    const inferred = inferReadingDomain(
                      {
                        systemPromptPreset: curConfig.systemPromptPreset,
                        bookTitle: curBookTitle,
                        surroundingText: curSurrounding,
                        queryText: curText,
                      },
                      indexes,
                    )
                    return {
                      hits: scanTermsInIndexes(indexes, curText, 4, inferred),
                      inferred,
                    }
                  })
                  .catch(() => ({
                    hits: [] as DictEntry[],
                    inferred: undefined as InferredDomainResult | undefined,
                  }))
              : Promise.resolve({
                  hits: [] as DictEntry[],
                  inferred: undefined as InferredDomainResult | undefined,
                }),
          ])

          if (
            abort.signal.aborted ||
            abortMapRef.current[targetMode] !== abort
          ) {
            return
          }
          setSlots((prev) => ({
            ...prev,
            [targetMode]: { ...prev[targetMode], ragCount: ragResults.length },
          }))

          const contextParts: string[] = []
          if (dictBundle.hits.length > 0) {
            const dictCtx = formatDictContextForAI(
              dictBundle.hits,
              1600,
              dictBundle.inferred,
            )
            if (dictCtx) contextParts.push(dictCtx)
          }
          const kbCtx = buildContext(ragResults, curConfig.ragContextLength)
          if (kbCtx) contextParts.push(kbCtx)
          const context = contextParts.join('\n\n') || undefined

          const systemPrompt = resolveSystemPrompt(curConfig) || undefined

          const result =
            targetMode === 'explain'
              ? await explainTextStream(curText, chatConfig, context, {
                  signal: abort.signal,
                  bookTitle: curBookTitle,
                  systemPrompt,
                  onChunk: scheduleFlush,
                })
              : await translateTextStream(curText, chatConfig, context, {
                  signal: abort.signal,
                  prompt: curConfig.translatePrompt,
                  systemPrompt,
                  bookTitle: curBookTitle,
                  onChunk: scheduleFlush,
                })

          const pendingRaf = rafMapRef.current[targetMode]
          if (pendingRaf !== null) {
            cancelAnimationFrame(pendingRaf)
            rafMapRef.current[targetMode] = null
          }
          if (abortMapRef.current[targetMode] !== abort) return

          setSlots((prev) => ({
            ...prev,
            [targetMode]: {
              ...prev[targetMode],
              text: accumulated || prev[targetMode].text,
              error:
                result.error && !result.aborted
                  ? result.error
                  : prev[targetMode].error,
            },
          }))
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return
          if (abortMapRef.current[targetMode] !== abort) return
          setSlots((prev) => ({
            ...prev,
            [targetMode]: {
              ...prev[targetMode],
              error: err instanceof Error ? err.message : 'Request failed',
            },
          }))
        } finally {
          if (abortMapRef.current[targetMode] === abort) {
            abortMapRef.current[targetMode] = null
            setSlots((prev) => ({
              ...prev,
              [targetMode]: { ...prev[targetMode], loading: false },
            }))
          }
        }
      })()
    },
    [],
  )

  // Reset cached AI slots ONLY when the selected source text changes (or on unmount)
  useEffect(() => {
    const rafMap = rafMapRef.current
    const abortMap = abortMapRef.current
    const startedModes = startedModesRef.current

    startedModes.clear()
    setSlots({
      translate: createEmptySlot(),
      explain: createEmptySlot(),
    })
    return () => {
      for (const m of ['translate', 'explain'] as const) {
        const rafId = rafMap[m]
        if (rafId !== null) {
          cancelAnimationFrame(rafId)
          rafMap[m] = null
        }
        abortMap[m]?.abort()
        abortMap[m] = null
      }
      startedModes.clear()
    }
  }, [text])

  // Start the active AI mode lazily on first visit without cancelling the other tab
  useEffect(() => {
    if (mode === 'translate' || mode === 'explain') {
      runStreamForMode(mode, false)
    }
  }, [mode, text, runStreamForMode])

  // Observe popup size cleanly instead of forcing sync layout reflow on every token
  useEffect(() => {
    const el = popupRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const nextW = Math.round(entry.contentRect.width)
      const nextH = Math.round(entry.contentRect.height)
      if (nextW > 0) setWidth((w) => (Math.abs(w - nextW) > 4 ? nextW : w))
      if (nextH > 0) setHeight((h) => (Math.abs(h - nextH) > 4 ? nextH : h))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const exportableText =
    mode === 'dictionary'
      ? activeDictEntry
        ? `${activeDictEntry.zh} (${formatEntryTermsLine(
            activeDictEntry,
          )}) — 《${activeDictEntry.dictTitle}》p.${activeDictEntry.page}\n\n${
            showEnOriginal && activeDictEntry.enBody
              ? `${activeDictEntry.body}\n\n${activeDictEntry.enBody}`
              : activeDictEntry.body || activeDictEntry.enBody || ''
          }`
        : ''
      : resultText

  const handleCopy = useCallback(async () => {
    if (!exportableText) return
    try {
      await navigator.clipboard.writeText(exportableText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      console.error('Failed to copy text:', err)
    }
  }, [exportableText])

  const handleSaveAsNote = useCallback(() => {
    if (!exportableText || !onSaveAsNote) return
    onSaveAsNote(exportableText)
    setSavedNote(true)
    setTimeout(() => setSavedNote(false), 1800)
  }, [onSaveAsNote, exportableText])

  const handleSaveToVocab = useCallback(async () => {
    if (!activeDictEntry) return
    const saved = await saveVocabItem({
      term: activeDictEntry.zh,
      dictTitle: activeDictEntry.dictTitle,
      termsLine: formatEntryTermsLine(activeDictEntry) || undefined,
      definition: activeDictEntry.body || activeDictEntry.enBody || '',
      quote: text.trim() || undefined,
      bookTitle,
      page: activeDictEntry.page > 0 ? activeDictEntry.page : undefined,
    })
    if (saved) setSavedVocab(true)
  }, [activeDictEntry, bookTitle, text])

  const handleOpenInSidebarDict = useCallback(
    (entry: DictEntry) => {
      setDictionaryJump({ dictId: entry.dictId, entryId: entry.id })
      setAction('dictionary')
      onClose()
    },
    [onClose, setAction, setDictionaryJump],
  )

  const activeEntryIndex = activeDictEntry
    ? dictIndexes.find((idx) => idx.meta.id === activeDictEntry.dictId) ?? null
    : null

  // Position relative to container
  const anchorLeft = anchorRect.left + viewRect.left - containerRect.left
  const anchorTop = anchorRect.top + viewRect.top - containerRect.top
  const anchorRight = anchorLeft + anchorRect.width
  const anchorBottom = anchorTop + anchorRect.height

  const viewportWidth = containerRect.width
  const viewportHeight = containerRect.height
  const margin = 10

  const spaceRight = viewportWidth - anchorRight
  const spaceLeft = anchorLeft
  const spaceBottom = viewportHeight - anchorBottom
  const spaceTop = anchorTop

  let left: number
  if (spaceRight >= width + margin) {
    left = anchorRight + margin
  } else if (spaceLeft >= width + margin) {
    left = anchorLeft - width - margin
  } else {
    left = anchorLeft + anchorRect.width / 2 - width / 2
  }

  let top: number
  if (spaceBottom >= height + margin) {
    top = anchorBottom + margin
  } else if (spaceTop >= height + margin) {
    top = anchorTop - height - margin
  } else {
    top = Math.max(margin, (viewportHeight - height) / 2)
  }

  left = Math.max(margin, Math.min(left, viewportWidth - width - margin))
  top = Math.max(margin, Math.min(top, viewportHeight - height - margin))

  const effectiveLeft = dragPos
    ? Math.max(
        margin,
        Math.min(
          dragPos.left,
          Math.max(margin, viewportWidth - width - margin),
        ),
      )
    : left
  const effectiveTop = dragPos
    ? Math.max(
        margin,
        Math.min(
          dragPos.top,
          Math.max(margin, viewportHeight - height - margin),
        ),
      )
    : top

  const handleHeaderDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('button')) return
    e.preventDefault()
    e.stopPropagation()

    dragCleanupRef.current?.()
    dragOriginRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      startLeft: effectiveLeft,
      startTop: effectiveTop,
    }

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove, true)
      window.removeEventListener('mouseup', onUp, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('blur', onUp)
      dragCleanupRef.current = null
    }
    const onUp = () => {
      dragOriginRef.current = null
      cleanup()
    }
    const onMove = (ev: MouseEvent) => {
      if ((ev.buttons & 1) === 0) {
        onUp()
        return
      }
      const origin = dragOriginRef.current
      if (!origin) return
      setDragPos({
        left: origin.startLeft + (ev.clientX - origin.mouseX),
        top: origin.startTop + (ev.clientY - origin.mouseY),
      })
    }

    dragCleanupRef.current = cleanup
    // Capture phase ensures `popupRef`'s `onMouseUp={stopPropagation}` never blocks drag release!
    window.addEventListener('mousemove', onMove, true)
    window.addEventListener('mouseup', onUp, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('blur', onUp)
  }

  const showActions =
    mode === 'dictionary'
      ? Boolean(activeDictEntry)
      : !loading && Boolean(resultText)

  return (
    <div
      ref={popupRef}
      data-selection-popup="true"
      className="bg-surface/95 text-on-surface border-outline-variant/60 shadow-3 absolute z-[60] flex w-[min(calc(100%-20px),450px)] flex-col overflow-hidden rounded-2xl border backdrop-blur-md"
      style={{
        left: `${effectiveLeft}px`,
        top: `${effectiveTop}px`,
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Draggable Header with Mode Switcher + Pin */}
      <div
        onMouseDown={handleHeaderDragStart}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          setDragPos(null)
        }}
        className="border-outline-variant/40 bg-surface1 flex cursor-move select-none items-center justify-between gap-2 border-b px-3 py-2"
      >
        <div className="flex items-center gap-1.5">
          <MdDragIndicator
            size={14}
            className="text-outline/50 shrink-0"
            title={t('drag_move')}
          />
          <div className="bg-surface-variant/80 flex items-center rounded-lg p-0.5">
            <button
              type="button"
              onClick={() => setMode('translate')}
              className={clsx(
                'typescale-label-medium flex items-center gap-1 rounded-md px-2 py-1 transition-all',
                mode === 'translate'
                  ? 'bg-surface text-primary font-medium shadow-sm'
                  : 'text-outline hover:text-on-surface',
              )}
            >
              <MdTranslate size={14} />
              <span>{t('translate')}</span>
              {slots.translate.loading && (
                <span
                  className="bg-primary h-1.5 w-1.5 animate-pulse rounded-full"
                  title={t('bg_generating')}
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => setMode('explain')}
              className={clsx(
                'typescale-label-medium flex items-center gap-1 rounded-md px-2 py-1 transition-all',
                mode === 'explain'
                  ? 'bg-surface text-primary font-medium shadow-sm'
                  : 'text-outline hover:text-on-surface',
              )}
            >
              <MdAutoAwesome size={14} />
              <span>{t('explain')}</span>
              {slots.explain.loading && (
                <span
                  className="bg-primary h-1.5 w-1.5 animate-pulse rounded-full"
                  title={t('bg_generating')}
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => setMode('dictionary')}
              className={clsx(
                'typescale-label-medium flex items-center gap-1 rounded-md px-2 py-1 transition-all',
                mode === 'dictionary'
                  ? 'bg-surface text-primary font-medium shadow-sm'
                  : 'text-outline hover:text-on-surface',
              )}
            >
              <MdMenuBook size={14} />
              <span>{t('dictionary')}</span>
              {dictMatches.length > 0 && (
                <span className="bg-primary/10 text-primary rounded-full px-1 font-mono text-[10px]">
                  {dictMatches.length}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-0.5">
          {mode !== 'dictionary' &&
            (loading ? (
              <IconButton
                title={t('stop')}
                Icon={MdStop}
                size={scale(17, 19)}
                className="text-error"
                onClick={() => stopModeStream(mode)}
              />
            ) : (
              <IconButton
                title={t('retry')}
                Icon={MdRefresh}
                size={scale(17, 19)}
                className="text-outline hover:text-on-surface"
                onClick={() => runStreamForMode(mode, true)}
              />
            ))}
          <IconButton
            title={pinned ? t('unpin') : t('pin')}
            Icon={MdPushPin}
            size={scale(16, 18)}
            className={clsx(
              'transition-transform',
              pinned
                ? 'text-primary bg-primary/10 -rotate-45'
                : 'text-outline hover:text-on-surface',
            )}
            onClick={() => setPinned((p) => !p)}
          />
          <IconButton
            title={t('close')}
            Icon={MdClose}
            size={scale(17, 19)}
            className="text-outline hover:text-on-surface"
            onClick={onClose}
          />
        </div>
      </div>

      {/* Original excerpt preview */}
      <div className="border-outline-variant/30 bg-surface1 border-b px-3.5 py-2">
        <div className="line-clamp-2 text-outline border-primary/40 select-text border-l-2 pl-2 text-xs leading-relaxed">
          {text}
        </div>
      </div>

      {/* Body */}
      <div className="scroll typescale-body-medium text-on-surface max-h-[330px] select-text overflow-y-auto px-3.5 py-3 leading-relaxed">
        {mode === 'dictionary' ? (
          dictLoading ? (
            <div className="text-outline py-4 text-center text-xs">
              {t('dictionary.loading')}
            </div>
          ) : activeDictEntry ? (
            <div className="space-y-2.5">
              {/* Context-aware domain disambiguation indicator + multi-dict switch pills */}
              {(dictMatches.length > 1 ||
                (inferredDomain && inferredDomain.domain !== 'balanced')) && (
                <div className="flex flex-wrap items-center gap-1">
                  {inferredDomain && inferredDomain.domain !== 'balanced' && (
                    <span
                      title={`Psychoanalysis: ${inferredDomain.scores.psychoanalysis} · Philosophy: ${inferredDomain.scores.philosophy}`}
                      className="bg-tertiary-container/70 text-on-tertiary-container rounded-full px-2 py-0.5 text-[10px] font-medium"
                    >
                      {t('domain_disambig')} ·{' '}
                      {isZhLocale
                        ? inferredDomain.labelZh
                        : inferredDomain.labelEn}
                    </span>
                  )}
                  {dictMatches.length > 1 &&
                    dictMatches.map((entry) => (
                      <button
                        key={entry.uid}
                        type="button"
                        onClick={() => {
                          userPickedDictRef.current = true
                          setActiveDictEntry(entry)
                          setShowEnOriginal(false)
                        }}
                        className={clsx(
                          'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                          activeDictEntry.uid === entry.uid
                            ? 'bg-primary text-on-primary border-primary font-medium'
                            : 'bg-surface1 border-outline-variant/60 text-on-surface-variant hover:border-primary/50',
                        )}
                      >
                        <span>{entry.zh}</span>
                        <span className="text-[9.5px] opacity-75">
                          {entry.dictShortTitle}
                        </span>
                      </button>
                    ))}
                </div>
              )}

              {/* Headword + Source + Multilingual Badges */}
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-baseline gap-1.5">
                    <span className="text-on-surface text-sm font-semibold">
                      {activeDictEntry.zh}
                    </span>
                    <span className="bg-surface-variant text-on-surface-variant rounded px-1.5 py-0.5 text-[10px]">
                      {activeDictEntry.dictShortTitle}
                      {activeDictEntry.page > 0
                        ? ` · p.${activeDictEntry.page}`
                        : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {activeDictEntry.en.map((w) => (
                      <span
                        key={`en-${w}`}
                        className="bg-primary-container/60 text-on-primary-container rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                      >
                        英 · {w}
                      </span>
                    ))}
                    {activeDictEntry.fr.map((w) => (
                      <span
                        key={`fr-${w}`}
                        className="bg-secondary-container/70 text-on-secondary-container rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                      >
                        法 · {w}
                      </span>
                    ))}
                    {activeDictEntry.de.map((w) => (
                      <span
                        key={`de-${w}`}
                        className="bg-surface-variant text-on-surface-variant rounded px-1.5 py-0.5 text-[10.5px]"
                      >
                        德 · {w}
                      </span>
                    ))}
                    {activeDictEntry.other.map((w) => (
                      <span
                        key={`ot-${w}`}
                        className="bg-surface-variant text-on-surface-variant rounded px-1.5 py-0.5 text-[10.5px]"
                      >
                        {w}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {activeDictEntry.enBody && (
                    <button
                      type="button"
                      onClick={() => setShowEnOriginal((v) => !v)}
                      className={clsx(
                        'rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors',
                        showEnOriginal
                          ? 'bg-primary text-on-primary border-primary'
                          : 'bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface',
                      )}
                    >
                      EN
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleOpenInSidebarDict(activeDictEntry)}
                    title={t('dictionary.open_sidebar')}
                    className="text-primary hover:bg-primary/10 inline-flex items-center rounded-md p-1 transition-colors"
                  >
                    <MdOpenInNew size={14} />
                  </button>
                </div>
              </div>

              {/* Chinese Entry Paragraphs */}
              {activeDictEntry.body && (
                <div className="text-on-surface space-y-2 text-[13px] leading-relaxed">
                  {activeDictEntry.body.split('\n\n').map((para, idx) => (
                    <p
                      key={idx}
                      className={clsx(
                        para.startsWith('【注】')
                          ? 'bg-surface1 text-on-surface-variant rounded-lg px-2 py-1.5 text-[11.5px]'
                          : '',
                      )}
                    >
                      {para}
                    </p>
                  ))}
                </div>
              )}

              {/* Optional English Original for bilingual Western Philosophy entries */}
              {showEnOriginal && activeDictEntry.enBody && (
                <div className="border-outline-variant/40 text-on-surface-variant space-y-1.5 border-t pt-2 text-[12px] leading-relaxed">
                  <div className="text-outline text-[10.5px] font-medium">
                    English Original
                  </div>
                  {activeDictEntry.enBody.split('\n\n').map((para, idx) => (
                    <p key={idx}>{para}</p>
                  ))}
                </div>
              )}

              {/* Interactive Cross-References inside popup */}
              {activeEntryIndex && activeDictEntry.seeAlso.length > 0 && (
                <div className="border-outline-variant/40 flex flex-wrap items-center gap-1 border-t pt-2">
                  <span className="text-outline mr-1 text-[10.5px]">
                    {t('dictionary.see_also')}:
                  </span>
                  {activeDictEntry.seeAlso.slice(0, 8).map((refId) => {
                    const target = activeEntryIndex.byId.get(refId)
                    if (!target) return null
                    return (
                      <button
                        key={refId}
                        type="button"
                        onClick={() => {
                          setActiveDictEntry(target)
                          setShowEnOriginal(false)
                        }}
                        className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface rounded-full border px-2 py-0.5 text-[10.5px] transition-colors"
                      >
                        {target.zh}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5 py-3 text-center">
              <div className="text-outline text-xs">
                {t('dictionary.no_match')}
              </div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setMode('explain')}
                  className="bg-primary text-on-primary rounded-lg px-2.5 py-1 text-xs font-medium"
                >
                  {t('explain')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAction('dictionary')
                    onClose()
                  }}
                  className="bg-surface1 border-outline-variant/60 text-on-surface-variant rounded-lg border px-2.5 py-1 text-xs"
                >
                  {t('dictionary.browse_all')}
                </button>
              </div>
            </div>
          )
        ) : (
          <>
            {loading && !resultText && (
              <div className="text-on-surface-variant flex items-center gap-2 text-xs">
                <span className="bg-primary h-2 w-2 animate-ping rounded-full" />
                <span>
                  {mode === 'explain'
                    ? t('explain.loading')
                    : t('translate.loading')}
                </span>
              </div>
            )}
            {error && (
              <div className="bg-error-container/50 text-error rounded-lg px-2.5 py-2 text-xs">
                {error}
              </div>
            )}
            {resultText && (
              <div className="text-[13.5px] leading-relaxed">
                <Markdown content={resultText} />
                {loading && (
                  <span className="bg-primary ml-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm align-middle" />
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer Actions */}
      {(exportableText ||
        ragCount > 0 ||
        dictMatches.length > 0 ||
        onAskBook) && (
        <div className="border-outline-variant/40 bg-surface1 flex flex-wrap items-center justify-between gap-2 border-t px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {mode !== 'dictionary' &&
              dictMatches.slice(0, 2).map((entry) => (
                <button
                  key={entry.uid}
                  type="button"
                  onClick={() => {
                    setActiveDictEntry(entry)
                    setShowEnOriginal(false)
                    setMode('dictionary')
                  }}
                  className="bg-primary-container/70 text-on-primary-container hover:bg-primary-container inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors"
                >
                  <MdMenuBook size={12} />
                  <span>{entry.zh}</span>
                </button>
              ))}
            {mode !== 'dictionary' && ragCount > 0 && (
              <span className="bg-surface-variant text-on-surface-variant inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
                <MdLibraryBooks size={12} />
                {t('rag_sources').replace('{n}', String(ragCount))}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {showActions && (
              <button
                type="button"
                onClick={handleCopy}
                className={clsx(
                  'typescale-body-small inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors',
                  copied
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
                )}
              >
                {copied ? <MdCheck size={14} /> : <MdContentCopy size={14} />}
                <span>{copied ? t('copied') : t('copy')}</span>
              </button>
            )}
            {showActions && mode === 'dictionary' && activeDictEntry && (
              <button
                type="button"
                onClick={handleSaveToVocab}
                className={clsx(
                  'typescale-body-small inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors',
                  savedVocab
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
                )}
              >
                {savedVocab ? <MdStar size={14} /> : <MdStarBorder size={14} />}
                <span>{savedVocab ? t('saved_vocab') : t('save_vocab')}</span>
              </button>
            )}
            {showActions && onSaveAsNote && (
              <button
                type="button"
                onClick={handleSaveAsNote}
                className={clsx(
                  'typescale-body-small inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors',
                  savedNote
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
                )}
              >
                {savedNote ? (
                  <MdCheck size={14} />
                ) : (
                  <MdBookmarkAdd size={14} />
                )}
                <span>{savedNote ? t('saved_note') : t('save_note')}</span>
              </button>
            )}
            {onAskBook && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onAskBook(text)
                }}
                className="typescale-body-small text-primary hover:bg-primary/10 inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors"
              >
                <MdQuestionAnswer size={14} />
                <span>{t('ask_book')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
