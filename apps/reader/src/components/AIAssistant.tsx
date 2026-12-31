import { Overlay } from '@literal-ui/core'
import clsx from 'clsx'
import dynamic from 'next/dynamic'
import { useEffect, useRef, useState } from 'react'
import {
  MdAutoAwesome,
  MdCheck,
  MdClose,
  MdContentCopy,
  MdLibraryBooks,
  MdQuestionAnswer,
  MdRefresh,
  MdStop,
  MdSummarize,
  MdTranslate,
} from 'react-icons/md'

import {
  getEnabledPresetDictIds,
  resolveChatProvider,
  toChatProviderConfig,
} from '../aiConfig'
import { useAIConfig, useTranslation } from '../hooks'
import type { BookTab, DocumentTab } from '../models'
import { scale } from '../platform'
import { resolveSystemPrompt } from '../promptPresets'

import { Button, IconButton } from './Button'
import { Markdown } from './Markdown'

const BookChat = dynamic(() => import('./BookChat'), { ssr: false })

export interface PendingChatPrompt {
  id: number
  text: string
}

interface AIAssistantProps {
  tab: DocumentTab
  pendingChatPrompt?: PendingChatPrompt | null
  onConsumeChatPrompt?: () => void
}

export const AIAssistant: React.FC<AIAssistantProps> = ({
  tab,
  pendingChatPrompt,
  onConsumeChatPrompt,
}) => {
  const [position, setPosition] = useState({ x: 20, y: 100 })
  const [isDragging, setIsDragging] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const [showChat, setShowChat] = useState(false)
  const [chatInitialPrompt, setChatInitialPrompt] = useState<
    string | undefined
  >(undefined)
  const [showSummary, setShowSummary] = useState(false)
  const [resultKind, setResultKind] = useState<'summary' | 'translate'>(
    'summary',
  )
  const [summaryText, setSummaryText] = useState<string>('')
  const [summaryRagCount, setSummaryRagCount] = useState(0)
  const [summaryCopied, setSummaryCopied] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>('')
  const [translating, setTranslating] = useState(false)
  const [translateProgress, setTranslateProgress] = useState(0)
  const [translateStatus, setTranslateStatus] = useState<string>('')
  const buttonRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const dragStartPos = useRef({ x: 0, y: 0 })
  const dragCurrentPos = useRef({ x: 20, y: 100 })
  const dragStartMousePos = useRef({ x: 0, y: 0 })
  const hasDragged = useRef(false)
  const draggingRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const translateAbortRef = useRef<AbortController | null>(null)
  const rafFlushRef = useRef<number | null>(null)
  const [config] = useAIConfig()
  const t = useTranslation('ai_assistant')
  const tChat = useTranslation('book_chat')

  // Open BookChat when triggered externally (e.g. from text selection menu)
  useEffect(() => {
    if (!pendingChatPrompt) return
    const formatted = `${tChat('ask_selection_prefix')}\n\n> ${
      pendingChatPrompt.text
    }`
    setChatInitialPrompt(formatted)
    setShowMenu(false)
    setShowChat(true)
    onConsumeChatPrompt?.()
  }, [pendingChatPrompt, onConsumeChatPrompt, tChat])

  // Load saved position from localStorage
  useEffect(() => {
    const saved = localStorage.getItem('aiAssistantPosition')
    if (saved) {
      try {
        const { x, y } = JSON.parse(saved)
        dragCurrentPos.current = { x, y }
        setPosition({ x, y })
      } catch {
        // Ignore parse errors
      }
    }
  }, [])

  // Cleanup any pending animation frame on unmount
  useEffect(() => {
    return () => {
      if (rafFlushRef.current !== null) {
        cancelAnimationFrame(rafFlushRef.current)
      }
    }
  }, [])

  // Direct GPU-compositor pointer drag (0 React re-renders during drag)
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    const container = tab.container
    if (!container) return

    e.currentTarget.setPointerCapture(e.pointerId)
    hasDragged.current = false
    draggingRef.current = true
    dragStartPos.current = { ...position }
    dragCurrentPos.current = { ...position }
    dragStartMousePos.current = { x: e.clientX, y: e.clientY }
    setIsDragging(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    const container = tab.container
    const btn = buttonRef.current
    if (!container || !btn) return

    const deltaX = e.clientX - dragStartMousePos.current.x
    const deltaY = e.clientY - dragStartMousePos.current.y
    if (deltaX * deltaX + deltaY * deltaY > 25) {
      hasDragged.current = true
    }

    const containerRect = container.getBoundingClientRect()
    const maxX = Math.max(8, containerRect.width - 46 - 8)
    const maxY = Math.max(8, containerRect.height - 46 - 8)
    const nextX = Math.max(8, Math.min(dragStartPos.current.x + deltaX, maxX))
    const nextY = Math.max(8, Math.min(dragStartPos.current.y + deltaY, maxY))

    dragCurrentPos.current = { x: nextX, y: nextY }
    // Direct GPU compositor transform without triggering React reconciliation
    btn.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`
  }

  const finishPointerDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // ignore
    }
    setIsDragging(false)
    const finalPos = { ...dragCurrentPos.current }
    setPosition(finalPos)
    localStorage.setItem('aiAssistantPosition', JSON.stringify(finalPos))
  }

  const hasEpubTranslations = () => {
    if (tab.isPdf) return false
    const contents = (tab as BookTab).rendition?.getContents()
    const doc = contents?.[0]?.document
    return Boolean(doc?.querySelector('.ai-translation'))
  }

  const handleSummarize = async () => {
    setShowMenu(false)
    setShowSummary(true)
    setResultKind('summary')
    setLoading(true)
    setError('')
    setSummaryText('')
    setSummaryRagCount(0)

    const abort = new AbortController()
    abortRef.current = abort

    try {
      const { getCurrentPageText } = await import('../bookAI/text')
      const text = await getCurrentPageText(tab)
      if (text === null) {
        setError(t('summarize.error.no_content'))
        setLoading(false)
        return
      }
      if (!text) {
        setError(t('summarize.error.no_text'))
        setLoading(false)
        return
      }

      const provider = resolveChatProvider(config)
      if (!provider) {
        setError(t('summarize.error.failed'))
        return
      }
      const chatConfig = toChatProviderConfig(provider)

      const [
        { summarizeTextStream },
        { searchKBWithConfig },
        { buildContext },
        {
          loadPresetDictionaries,
          inferReadingDomain,
          scanTermsInIndexes,
          formatDictContextForAI,
        },
      ] = await Promise.all([
        import('../utils/summarize'),
        import('../bookAI/kbSearch'),
        import('../utils/rag'),
        import('../utils/presetDicts'),
      ])
      const enabledDictIds = getEnabledPresetDictIds(config)
      const cleanBookTitle = tab.title.replace(/\.(pdf|epub)$/i, '')
      const [ragResults, dictIndexes] = await Promise.all([
        searchKBWithConfig(text, config),
        enabledDictIds.length > 0
          ? loadPresetDictionaries(enabledDictIds).catch(() => [])
          : Promise.resolve([]),
      ])
      if (abort.signal.aborted) return
      const inferred = inferReadingDomain(
        {
          systemPromptPreset: config.systemPromptPreset,
          bookTitle: cleanBookTitle,
          surroundingText: text,
          queryText: text,
        },
        dictIndexes,
      )
      const dictHits =
        dictIndexes.length > 0
          ? scanTermsInIndexes(dictIndexes, text, 4, inferred)
          : []
      setSummaryRagCount(ragResults.length + dictHits.length)
      const dictCtx = formatDictContextForAI(dictHits, 1400, inferred)
      const kbCtx = buildContext(ragResults, config.ragContextLength)
      const context = [dictCtx, kbCtx].filter(Boolean).join('\n\n') || undefined

      let accumulated = ''
      const flush = () => {
        rafFlushRef.current = null
        setSummaryText(accumulated)
      }
      const systemPrompt = resolveSystemPrompt(config) || undefined
      const result = await summarizeTextStream(text, chatConfig, context, {
        signal: abort.signal,
        prompt: config.summarizePrompt,
        systemPrompt,
        onChunk: (chunk) => {
          accumulated += chunk
          if (rafFlushRef.current === null) {
            rafFlushRef.current = requestAnimationFrame(flush)
          }
        },
      })
      if (rafFlushRef.current !== null) {
        cancelAnimationFrame(rafFlushRef.current)
        rafFlushRef.current = null
      }
      if (accumulated) setSummaryText(accumulated)

      if (result.error && !result.aborted) {
        setError(result.error)
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      setError(err instanceof Error ? err.message : t('summarize.error.failed'))
    } finally {
      setLoading(false)
      abortRef.current = null
    }
  }

  const handleTranslatePage = async () => {
    setShowMenu(false)
    setTranslating(true)
    setTranslateProgress(0)
    setTranslateStatus('')
    setError('')

    try {
      if (tab.isPdf) {
        setTranslating(false)
        setShowSummary(true)
        setResultKind('translate')
        setError('')
        setSummaryText('')
        setSummaryRagCount(0)

        const { getCurrentPageText } = await import('../bookAI/text')
        const text = await getCurrentPageText(tab)
        if (!text) {
          setError(t('translate.error.no_content'))
          setLoading(false)
          return
        }
        const provider = resolveChatProvider(config)
        if (!provider) {
          setError(t('translate.error.failed'))
          return
        }
        const chatConfig = toChatProviderConfig(provider)

        setLoading(true)
        const abort = new AbortController()
        abortRef.current = abort

        const [
          { translateTextStream },
          { searchKBWithConfig },
          { buildContext },
          {
            loadPresetDictionaries,
            inferReadingDomain,
            scanTermsInIndexes,
            formatDictContextForAI,
          },
        ] = await Promise.all([
          import('../utils/translate'),
          import('../bookAI/kbSearch'),
          import('../utils/rag'),
          import('../utils/presetDicts'),
        ])
        const enabledDictIds = getEnabledPresetDictIds(config)
        const cleanBookTitle = tab.title.replace(/\.(pdf|epub)$/i, '')
        const [ragResults, dictIndexes] = await Promise.all([
          searchKBWithConfig(text, config),
          enabledDictIds.length > 0
            ? loadPresetDictionaries(enabledDictIds).catch(() => [])
            : Promise.resolve([]),
        ])
        if (abort.signal.aborted) return
        const inferred = inferReadingDomain(
          {
            systemPromptPreset: config.systemPromptPreset,
            bookTitle: cleanBookTitle,
            surroundingText: text,
            queryText: text,
          },
          dictIndexes,
        )
        const dictHits =
          dictIndexes.length > 0
            ? scanTermsInIndexes(dictIndexes, text, 5, inferred)
            : []
        setSummaryRagCount(ragResults.length + dictHits.length)
        const dictCtx = formatDictContextForAI(dictHits, 1800, inferred)
        const kbCtx = buildContext(ragResults, config.ragContextLength)
        const context =
          [dictCtx, kbCtx].filter(Boolean).join('\n\n') || undefined

        let accumulated = ''
        const flush = () => {
          rafFlushRef.current = null
          setSummaryText(accumulated)
        }
        const systemPrompt = resolveSystemPrompt(config) || undefined
        const result = await translateTextStream(text, chatConfig, context, {
          signal: abort.signal,
          prompt: config.translatePrompt,
          systemPrompt,
          bookTitle: cleanBookTitle,
          onChunk: (chunk) => {
            accumulated += chunk
            if (rafFlushRef.current === null) {
              rafFlushRef.current = requestAnimationFrame(flush)
            }
          },
        })
        if (rafFlushRef.current !== null) {
          cancelAnimationFrame(rafFlushRef.current)
          rafFlushRef.current = null
        }
        if (accumulated) setSummaryText(accumulated)
        if (result.error && !result.aborted) setError(result.error)
        setLoading(false)
        abortRef.current = null
        return
      }

      const contents = (tab as BookTab).rendition?.getContents()
      if (!contents || contents.length === 0) {
        setError(t('translate.error.no_content'))
        setTranslating(false)
        return
      }

      const view = contents[0]!
      const doc = view.document

      const hasTranslations = doc.querySelector('.ai-translation')
      if (hasTranslations) {
        const { removeTranslations } = await import('../utils/translatePage')
        removeTranslations(doc)
        ;(tab as BookTab).rendition?.resize()
        setTranslating(false)
        setTranslateStatus(t('translate.removed'))
        setTimeout(() => setTranslateStatus(''), 2000)
        return
      }

      const [
        { extractParagraphs, translatePage },
        { searchKBWithConfig },
        { buildContext },
        {
          loadPresetDictionaries,
          inferReadingDomain,
          scanTermsInIndexes,
          formatDictContextForAI,
        },
      ] = await Promise.all([
        import('../utils/translatePage'),
        import('../bookAI/kbSearch'),
        import('../utils/rag'),
        import('../utils/presetDicts'),
      ])
      const paragraphs = extractParagraphs(doc)

      if (paragraphs.length === 0) {
        setError(t('translate.error.no_paragraphs'))
        setTranslating(false)
        return
      }

      const provider = resolveChatProvider(config)
      if (!provider) {
        setError(t('translate.error.failed'))
        return
      }
      const chatConfig = toChatProviderConfig(provider)

      const pageText = paragraphs.map((p) => p.text).join('\n')
      const cleanBookTitle = tab.title.replace(/\.(pdf|epub)$/i, '')
      const enabledDictIds = getEnabledPresetDictIds(config)
      const [ragResults, dictIndexes] = await Promise.all([
        searchKBWithConfig(pageText, config),
        enabledDictIds.length > 0
          ? loadPresetDictionaries(enabledDictIds).catch(() => [])
          : Promise.resolve([]),
      ])
      const inferredPageDomain = inferReadingDomain(
        {
          systemPromptPreset: config.systemPromptPreset,
          bookTitle: cleanBookTitle,
          surroundingText: pageText,
        },
        dictIndexes,
      )
      const context = buildContext(ragResults, config.ragContextLength)
      const getParagraphContext =
        dictIndexes.length > 0
          ? (paraText: string) => {
              const hits = scanTermsInIndexes(
                dictIndexes,
                paraText,
                4,
                inferredPageDomain,
              )
              return hits.length > 0
                ? formatDictContextForAI(hits, 1200, inferredPageDomain)
                : undefined
            }
          : undefined

      setTranslateStatus(`${t('translate.progress')}: 0/${paragraphs.length}`)

      const abort = new AbortController()
      translateAbortRef.current = abort

      const systemPrompt = resolveSystemPrompt(config) || undefined
      const result = await translatePage(
        paragraphs,
        chatConfig,
        (progress) => {
          setTranslateProgress(progress)
          const current = Math.round(progress * paragraphs.length)
          setTranslateStatus(
            `${t('translate.progress')}: ${current}/${paragraphs.length}`,
          )
        },
        context,
        3,
        config.translatePrompt,
        abort.signal,
        systemPrompt,
        getParagraphContext,
        cleanBookTitle,
      )
      translateAbortRef.current = null
      ;(tab as BookTab).rendition?.resize()

      if (result.aborted) {
        setTranslateStatus(t('translate.cancelled'))
      } else if (result.success > 0) {
        const successText = t('translate.success.detail')
          .replace('{success}', result.success.toString())
          .replace('{failed}', result.failed.toString())
        setTranslateStatus(`${t('translate.success')}: ${successText}`)
      } else {
        setError(t('translate.error.failed'))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('translate.error.failed'))
    } finally {
      translateAbortRef.current = null
      setTranslating(false)
      setLoading(false)
      setTimeout(() => {
        setTranslateStatus('')
        setTranslateProgress(0)
      }, 3000)
    }
  }

  const handleCopySummary = async () => {
    if (!summaryText) return
    try {
      await navigator.clipboard.writeText(summaryText)
      setSummaryCopied(true)
      setTimeout(() => setSummaryCopied(false), 1500)
    } catch {
      // Ignore clipboard failures
    }
  }

  const container = tab.container
  if (!container) return null

  const menuWidth = 220
  const menuHeight = 160
  const buttonSize = 46
  const containerRect = container.getBoundingClientRect()
  const clampedX = Math.max(
    8,
    Math.min(position.x, Math.max(8, containerRect.width - buttonSize - 8)),
  )
  const clampedY = Math.max(
    8,
    Math.min(position.y, Math.max(8, containerRect.height - buttonSize - 8)),
  )
  const buttonRight = clampedX + buttonSize
  const spaceRight = containerRect.width - buttonRight

  const menuLeft =
    spaceRight >= menuWidth + 10
      ? buttonRight + 10
      : Math.max(8, clampedX - menuWidth - 10)
  const menuTop = Math.max(
    8,
    Math.min(clampedY, Math.max(8, containerRect.height - menuHeight - 8)),
  )

  const pageTranslated = showMenu && hasEpubTranslations()

  return (
    <>
      {isDragging && (
        <div className="absolute inset-0 z-[40] cursor-grabbing" />
      )}
      <div
        ref={buttonRef}
        className={clsx(
          'bg-primary text-on-primary shadow-3 absolute left-0 top-0 z-50 flex h-[46px] w-[46px] cursor-move select-none items-center justify-center rounded-full transition-shadow duration-150',
          isDragging ? 'shadow-4' : 'hover:shadow-4',
        )}
        style={{
          transform: `translate3d(${clampedX}px, ${clampedY}px, 0)`,
          willChange: 'transform',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          touchAction: 'none',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointerDrag}
        onPointerCancel={finishPointerDrag}
        onClick={(e) => {
          if (hasDragged.current || draggingRef.current) {
            e.preventDefault()
            e.stopPropagation()
            return
          }
          e.stopPropagation()
          setShowMenu((v) => !v)
        }}
      >
        <MdAutoAwesome size={scale(22, 24)} />
      </div>

      {showMenu && (
        <>
          <Overlay
            className="!z-[49] !bg-transparent"
            onMouseDown={() => setShowMenu(false)}
          />
          <div
            ref={menuRef}
            className="bg-surface/95 text-on-surface border-outline-variant/60 shadow-3 absolute z-50 w-[220px] rounded-2xl border p-1.5 backdrop-blur-md"
            style={{
              left: `${menuLeft}px`,
              top: `${menuTop}px`,
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="space-y-0.5">
              <button
                type="button"
                className="hover:bg-primary-container/50 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors"
                onClick={() => {
                  setShowMenu(false)
                  setChatInitialPrompt(undefined)
                  setShowChat(true)
                }}
              >
                <MdQuestionAnswer size={19} className="text-primary shrink-0" />
                <span className="typescale-body-medium font-medium">
                  {t('chat')}
                </span>
              </button>
              <button
                type="button"
                className="hover:bg-primary-container/50 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors"
                onClick={() => void handleSummarize()}
              >
                <MdSummarize size={19} className="text-primary shrink-0" />
                <span className="typescale-body-medium font-medium">
                  {t('summarize')}
                </span>
              </button>
              <button
                type="button"
                className="hover:bg-primary-container/50 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors disabled:opacity-50"
                onClick={() => void handleTranslatePage()}
                disabled={translating}
              >
                <MdTranslate size={19} className="text-primary shrink-0" />
                <span className="typescale-body-medium font-medium">
                  {pageTranslated ? t('translate.remove') : t('translate.page')}
                </span>
              </button>
            </div>
          </div>
        </>
      )}

      {showChat && (
        <BookChat
          tab={tab}
          initialPrompt={chatInitialPrompt}
          onClose={() => {
            setShowChat(false)
            setChatInitialPrompt(undefined)
          }}
        />
      )}

      {showSummary && (
        <>
          <Overlay
            className="!z-[51] !bg-black/30 backdrop-blur-[1px]"
            onMouseDown={() => {
              abortRef.current?.abort()
              setShowSummary(false)
            }}
          />
          <div
            className="bg-surface text-on-surface border-outline-variant/60 shadow-4 fixed left-1/2 top-1/2 z-[51] flex max-h-[82vh] w-[min(calc(100vw-1.5rem),42rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border"
            onMouseDown={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="border-outline-variant/40 bg-surface1 flex items-center justify-between gap-2 border-b px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="bg-primary-container text-on-primary-container flex h-7 w-7 items-center justify-center rounded-lg">
                  {resultKind === 'translate' ? (
                    <MdTranslate size={17} />
                  ) : (
                    <MdSummarize size={17} />
                  )}
                </div>
                <span className="typescale-title-medium text-on-surface font-semibold">
                  {t(
                    resultKind === 'translate'
                      ? 'translate.page.title'
                      : 'summarize.title',
                  )}
                </span>
                {summaryRagCount > 0 && (
                  <span className="bg-primary-container/70 text-on-primary-container inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
                    <MdLibraryBooks size={12} />
                    {t('rag_used').replace('{n}', String(summaryRagCount))}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {loading && (
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => abortRef.current?.abort()}
                  >
                    <MdStop size={15} />
                    {t('summarize.stop')}
                  </Button>
                )}
                <IconButton
                  title={t('close')}
                  Icon={MdClose}
                  size={20}
                  className="text-outline hover:text-on-surface"
                  onClick={() => {
                    abortRef.current?.abort()
                    setShowSummary(false)
                  }}
                />
              </div>
            </div>

            {/* Modal Content with Markdown */}
            <div className="scroll typescale-body-medium text-on-surface min-h-[120px] flex-1 overflow-y-auto px-5 py-4 text-[14px] leading-relaxed">
              {loading && !summaryText && (
                <div className="text-on-surface-variant flex items-center gap-2 py-4">
                  <span className="bg-primary h-2 w-2 animate-ping rounded-full" />
                  <span>
                    {t(
                      resultKind === 'translate'
                        ? 'translate.loading'
                        : 'summarize.loading',
                    )}
                  </span>
                </div>
              )}
              {error && (
                <div className="bg-error-container/50 text-error rounded-xl px-3.5 py-2.5 text-sm">
                  {error}
                </div>
              )}
              {summaryText && (
                <div>
                  <Markdown content={summaryText} />
                  {loading && (
                    <span className="bg-primary ml-1 inline-block h-4 w-1.5 animate-pulse rounded-sm align-middle" />
                  )}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            {!loading && (summaryText || error) && (
              <div className="border-outline-variant/40 bg-surface1 flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5">
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="secondary"
                    compact
                    onClick={() =>
                      resultKind === 'translate'
                        ? void handleTranslatePage()
                        : void handleSummarize()
                    }
                  >
                    <MdRefresh size={15} />
                    {t('regenerate')}
                  </Button>
                  {summaryText && (
                    <Button
                      variant="secondary"
                      compact
                      onClick={() => void handleCopySummary()}
                      className={
                        summaryCopied
                          ? '!text-emerald-600 dark:!text-emerald-400'
                          : ''
                      }
                    >
                      {summaryCopied ? (
                        <MdCheck size={15} />
                      ) : (
                        <MdContentCopy size={15} />
                      )}
                      {summaryCopied ? t('copied') : t('copy')}
                    </Button>
                  )}
                </div>
                {summaryText && (
                  <Button
                    compact
                    onClick={() => {
                      const prompt = `${t(
                        'continue_chat',
                      )}:\n\n${summaryText.slice(0, 800)}`
                      setShowSummary(false)
                      setChatInitialPrompt(prompt)
                      setShowChat(true)
                    }}
                  >
                    <MdQuestionAnswer size={15} />
                    {t('continue_chat')}
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {translating && (
        <div
          className="bg-surface/95 text-on-surface border-outline-variant/60 shadow-3 fixed bottom-10 left-1/2 z-[51] w-[min(calc(100vw-2rem),360px)] -translate-x-1/2 rounded-2xl border p-4 backdrop-blur-md"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MdTranslate size={18} className="text-primary" />
              <span className="typescale-title-small text-on-surface font-semibold">
                {t('translate.page.title')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => translateAbortRef.current?.abort()}
              className="typescale-label-small text-error hover:bg-error/10 rounded-md px-2 py-0.5 font-medium transition-colors"
            >
              {t('translate.cancel')}
            </button>
          </div>
          <div className="typescale-body-small text-on-surface-variant mb-1.5 flex items-center justify-between">
            <span>{translateStatus || t('translate.loading')}</span>
            <span className="font-mono text-xs tabular-nums">
              {Math.round(translateProgress * 100)}%
            </span>
          </div>
          <div className="bg-surface-variant h-2 w-full overflow-hidden rounded-full">
            <div
              className="bg-primary h-full rounded-full transition-all duration-300"
              style={{ width: `${translateProgress * 100}%` }}
            />
          </div>
        </div>
      )}

      {translateStatus && !translating && (
        <div
          className="bg-surface/95 text-on-surface border-outline-variant/60 shadow-2 fixed bottom-10 left-1/2 z-[51] -translate-x-1/2 rounded-full border px-4 py-2 backdrop-blur-md"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="typescale-body-small font-medium">
            {translateStatus}
          </div>
        </div>
      )}
    </>
  )
}
