import { Overlay } from '@literal-ui/core'
import clsx from 'clsx'
import dynamic from 'next/dynamic'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  MdAdd,
  MdAutoAwesome,
  MdCheck,
  MdClose,
  MdContentCopy,
  MdDelete,
  MdDownload,
  MdHistory,
  MdLibraryBooks,
  MdMenuBook,
  MdOpenInFull,
  MdPsychology,
  MdQuestionAnswer,
  MdRefresh,
  MdSend,
  MdStop,
  MdViewSidebar,
} from 'react-icons/md'

import {
  getEnabledPresetDictIds,
  getRAGEmbeddingConfig,
  resolveChatProvider,
  toChatProviderConfig,
} from '../aiConfig'
import {
  BookChatNotReadyError,
  assembleBookChatPrompt,
} from '../bookAI/context'
import {
  addMessage,
  conversationTitleFromMessage,
  createConversation,
  createMessage,
  deleteConversation,
  getDigest,
  listConversations,
  listMessages,
  renameConversation,
  saveDigest,
  touchConversation,
} from '../bookAI/db'
import { generateBookDigest } from '../bookAI/digest'
import { BOOK_CHAT_TEMPERATURE, MAX_INPUT_CHARS } from '../bookAI/prompt'
import { getBookFingerprint, getDocumentSections } from '../bookAI/text'
import type {
  BookChatMessage,
  BookChatSource,
  BookConversation,
  BookDigest,
  DigestProgress,
} from '../bookAI/types'
import { useAIConfig, useMobile, useTranslation } from '../hooks'
import { getEnabledKBs } from '../knowledgeBase/db'
import type { KnowledgeBase } from '../knowledgeBase/types'
import type { DocumentTab, PdfTab } from '../models'
import { SYSTEM_PROMPT_PRESETS, resolveSystemPrompt } from '../promptPresets'
import type { SystemPromptPresetId } from '../promptPresets'
import { streamChatMessages } from '../utils/stream'

import { Button, IconButton } from './Button'
import { Markdown } from './Markdown'

const RetrievalEvalPanel = dynamic(() => import('./RetrievalEvalPanel'), {
  ssr: false,
})

interface BookChatProps {
  tab: DocumentTab
  initialPrompt?: string
  onClose: () => void
}

function isBookReady(tab: DocumentTab): boolean {
  if (tab.isPdf) return (tab as PdfTab).totalPages > 0
  return Boolean(tab.sections?.length)
}

function useBookReady(tab: DocumentTab): boolean {
  const [ready, setReady] = useState(() => isBookReady(tab))

  useEffect(() => {
    if (ready) return
    if (isBookReady(tab)) {
      setReady(true)
      return
    }

    const interval = window.setInterval(() => {
      if (isBookReady(tab)) {
        setReady(true)
        window.clearInterval(interval)
      }
    }, 400)
    const timeout = window.setTimeout(() => {
      window.clearInterval(interval)
    }, 10000)

    return () => {
      window.clearInterval(interval)
      window.clearTimeout(timeout)
    }
  }, [ready, tab])

  return ready
}

export const BookChat: React.FC<BookChatProps> = ({
  tab,
  initialPrompt,
  onClose,
}) => {
  const [config, setConfig] = useAIConfig()
  const t = useTranslation('book_chat')
  const tAi = useTranslation('ai')
  const isDev = process.env.NODE_ENV === 'development'
  const [showEval, setShowEval] = useState(false)
  const mobile = useMobile()
  const ready = useBookReady(tab)
  const bookId = tab.book.id

  const [layoutMode, setLayoutMode] = useState<'drawer' | 'modal'>(() => {
    if (typeof window === 'undefined') return 'drawer'
    return (
      (localStorage.getItem('flow.bookChatLayout') as 'drawer' | 'modal') ||
      'drawer'
    )
  })
  const [showHistoryInDrawer, setShowHistoryInDrawer] = useState(false)
  const [showDigestPreview, setShowDigestPreview] = useState(false)

  const [conversations, setConversations] = useState<BookConversation[]>([])
  const [conversationQuery, setConversationQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<BookChatMessage[]>([])
  const [input, setInput] = useState(initialPrompt ?? '')
  const [loadingList, setLoadingList] = useState(true)
  const [loadingMessages, setLoadingMessages] = useState(false)

  const [streaming, setStreaming] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [streamSources, setStreamSources] = useState<BookChatSource[]>([])

  const [error, setError] = useState('')
  const [persistFailed, setPersistFailed] = useState(false)

  const [digest, setDigest] = useState<BookDigest | null>(null)
  const [digestStale, setDigestStale] = useState(false)
  const [digestRunning, setDigestRunning] = useState(false)
  const [digestProgress, setDigestProgress] = useState<DigestProgress | null>(
    null,
  )
  const [digestError, setDigestError] = useState('')

  const [scopeKBs, setScopeKBs] = useState<KnowledgeBase[]>([])
  const [kbScope, setKbScope] = useState<string[] | null>(() => {
    if (typeof window === 'undefined') return null
    try {
      const raw = localStorage.getItem(`flow.kbScope.${bookId}`)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string')
        : null
    } catch {
      return null
    }
  })

  const activeIdRef = useRef<string | null>(null)
  const streamConversationRef = useRef<string | null>(null)
  const streamFlushTimer = useRef<number | null>(null)
  const partialText = useRef('')
  const chatAbort = useRef<AbortController | null>(null)
  const digestAbort = useRef<AbortController | null>(null)
  const deletedConversations = useRef<Set<string>>(new Set())
  const sendingRef = useRef(false)
  const mounted = useRef(true)
  const stickToBottom = useRef(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const sectionLabel = useCallback(
    (index: number) =>
      t('source.section_label').replace('{n}', String(index + 1)),
    [t],
  )

  const toggleLayoutMode = () => {
    const next = layoutMode === 'drawer' ? 'modal' : 'drawer'
    setLayoutMode(next)
    try {
      localStorage.setItem('flow.bookChatLayout', next)
    } catch {
      // Ignore storage errors
    }
  }

  const handleClose = useCallback(() => {
    chatAbort.current?.abort()
    digestAbort.current?.abort()
    if (streamFlushTimer.current !== null) {
      window.clearTimeout(streamFlushTimer.current)
      streamFlushTimer.current = null
    }
    onClose()
  }, [onClose])

  useEffect(() => {
    if (initialPrompt) {
      setInput(initialPrompt)
      setTimeout(() => {
        inputRef.current?.focus()
      }, 50)
    }
  }, [initialPrompt])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      chatAbort.current?.abort()
      digestAbort.current?.abort()
    }
  }, [])

  // Load conversations and the latest conversation's messages
  useEffect(() => {
    let cancelled = false

    const load = async () => {
      try {
        const list = await listConversations(bookId)
        if (cancelled) return
        setConversations(list)
        // If opened with an explicit selection quote, start fresh or stay in latest?
        // Staying in latest preserves context unless user clicks New Chat.
        const latest = list[0]
        if (latest) {
          activeIdRef.current = latest.id
          setActiveId(latest.id)
          const rows = await listMessages(latest.id)
          if (!cancelled) setMessages(rows)
        }
      } catch {
        if (!cancelled) setError(t('error.storage'))
      } finally {
        if (!cancelled) setLoadingList(false)
      }
    }

    load()
    return () => {
      cancelled = true
    }
  }, [bookId, t])

  useEffect(() => {
    getDigest(bookId)
      .then((value) => setDigest(value ?? null))
      .catch(() => setDigest(null))
  }, [bookId])

  useEffect(() => {
    let cancelled = false
    getEnabledKBs()
      .then((kbs) => {
        if (!cancelled) setScopeKBs(kbs)
      })
      .catch(() => {
        if (!cancelled) setScopeKBs([])
      })
    return () => {
      cancelled = true
    }
  }, [bookId])

  useEffect(() => {
    if (!ready || !digest) {
      setDigestStale(false)
      return
    }
    let cancelled = false
    getDocumentSections(tab, sectionLabel)
      .then((sections) => {
        if (cancelled || !sections) return
        setDigestStale(
          getBookFingerprint(sections).fingerprint !== digest.fingerprint,
        )
      })
      .catch(() => {
        // Ignore extraction failures; staleness is non-critical.
      })
    return () => {
      cancelled = true
    }
  }, [ready, digest, tab, sectionLabel])

  useEffect(() => {
    const element = scrollRef.current
    if (element && stickToBottom.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [messages, streamText, loadingMessages])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (showEval) return
      event.stopPropagation()
      handleClose()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [handleClose, showEval])

  useEffect(() => {
    if (mobile === false) inputRef.current?.focus()
  }, [mobile])

  // Auto-grow textarea height smoothly
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [input])

  const stopChat = () => chatAbort.current?.abort()

  const clearStreamFlush = () => {
    if (streamFlushTimer.current !== null) {
      window.clearTimeout(streamFlushTimer.current)
      streamFlushTimer.current = null
    }
  }

  const handleNew = () => {
    stopChat()
    clearStreamFlush()
    activeIdRef.current = null
    setActiveId(null)
    setMessages([])
    setInput('')
    setError('')
    setStreamText('')
    setStreamSources([])
    setShowHistoryInDrawer(false)
  }

  const handleSelect = (id: string) => {
    if (id === activeIdRef.current) {
      setShowHistoryInDrawer(false)
      return
    }
    stopChat()
    clearStreamFlush()
    activeIdRef.current = id
    setActiveId(id)
    setError('')
    setStreamText('')
    setStreamSources([])
    setLoadingMessages(true)
    setShowHistoryInDrawer(false)
    listMessages(id)
      .then((rows) => {
        if (activeIdRef.current === id) setMessages(rows)
      })
      .catch(() => setError(t('error.storage')))
      .finally(() => {
        if (activeIdRef.current === id) setLoadingMessages(false)
      })
  }

  const handleDelete = async (id: string) => {
    if (!window.confirm(t('delete_confirm'))) return
    stopChat()
    deletedConversations.current.add(id)
    try {
      await deleteConversation(id)
    } catch {
      setError(t('error.storage'))
      return
    }

    const remaining = conversations.filter(
      (conversation) => conversation.id !== id,
    )
    setConversations(remaining)

    if (id === activeIdRef.current) {
      const next = remaining[0]
      if (next) {
        activeIdRef.current = next.id
        setActiveId(next.id)
        listMessages(next.id)
          .then(setMessages)
          .catch(() => setMessages([]))
      } else {
        activeIdRef.current = null
        setActiveId(null)
        setMessages([])
      }
    }
  }

  const handleRename = async (id: string, currentTitle: string) => {
    const next = window.prompt(t('rename_prompt'), currentTitle)
    if (next === null) return
    const title = next.trim()
    if (!title || title === currentTitle) return

    try {
      await renameConversation(id, title)
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.id === id ? { ...conversation, title } : conversation,
        ),
      )
    } catch {
      setError(t('error.storage'))
    }
  }

  const filteredConversations = conversationQuery.trim()
    ? conversations.filter((conversation) =>
        conversation.title
          .toLowerCase()
          .includes(conversationQuery.trim().toLowerCase()),
      )
    : conversations

  const handleExport = () => {
    if (messages.length === 0) return
    const title =
      conversations.find((conversation) => conversation.id === activeId)
        ?.title || t('untitled')
    const body = messages
      .map(
        (message) =>
          `## ${message.role === 'user' ? 'User' : 'Assistant'}\n\n${
            message.content
          }`,
      )
      .join('\n\n')
    const blob = new Blob([`# ${title}\n\n${body}\n`], {
      type: 'text/markdown;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${title.replace(/[\\/:*?"<>|]/g, '_')}.md`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }

  const sendQuestion = async (
    overrideQuestion?: string,
    customHistory?: BookChatMessage[],
    skipUserBubble = false,
  ) => {
    const question = (overrideQuestion ?? input).trim()
    if (!question || streaming || sendingRef.current || !ready) return

    const provider = resolveChatProvider(config)
    if (!provider) {
      setError(t('error.no_provider'))
      return
    }

    sendingRef.current = true
    setError('')
    if (!overrideQuestion) setInput('')
    stickToBottom.current = true

    let conversationId = activeIdRef.current
    let localOnly = false

    const baseHistory = customHistory ?? messages

    if (!skipUserBubble) {
      const userMessage = createMessage({
        conversationId: conversationId ?? 'draft',
        bookId,
        role: 'user',
        content: question,
        status: 'complete',
      })

      if (!conversationId) {
        try {
          const conversation = await createConversation(
            bookId,
            conversationTitleFromMessage(question, t('untitled')),
          )
          conversationId = conversation.id
          userMessage.conversationId = conversationId
          activeIdRef.current = conversationId
          setActiveId(conversationId)
          setConversations((prev) => [conversation, ...prev])
        } catch {
          localOnly = true
          setPersistFailed(true)
        }
      }

      if (
        !localOnly &&
        !persistFailed &&
        conversationId &&
        !deletedConversations.current.has(conversationId)
      ) {
        addMessage(userMessage).catch(() => {
          setPersistFailed(true)
          setError(t('error.storage'))
        })
      }
      setMessages((prev) => [...prev, userMessage])
    }

    const streamConversationId = conversationId ?? 'draft'
    let assembled
    try {
      assembled = await assembleBookChatPrompt({
        tab,
        question,
        history: baseHistory,
        digest: digestStale ? null : digest,
        embeddingConfig: getRAGEmbeddingConfig(config),
        ragEnabled: config.enableKnowledgeBase !== false,
        contextLength: config.ragContextLength ?? 1000,
        sectionLabel,
        kbIds: effectiveKbIds,
        systemPrompt: resolveSystemPrompt(config) || undefined,
        systemPromptPreset: config.systemPromptPreset,
        enabledPresetDicts: getEnabledPresetDictIds(config),
      })
    } catch (err) {
      setError(
        err instanceof BookChatNotReadyError
          ? t('error.book_not_ready')
          : t('error.failed'),
      )
      sendingRef.current = false
      return
    }

    clearStreamFlush()
    const abort = new AbortController()
    chatAbort.current = abort
    streamConversationRef.current = streamConversationId
    partialText.current = ''
    setStreaming(true)
    setStreamText('')
    setStreamSources(assembled.sources)

    let result
    try {
      result = await streamChatMessages(
        assembled.messages,
        toChatProviderConfig(provider),
        {
          signal: abort.signal,
          temperature: BOOK_CHAT_TEMPERATURE,
          onChunk: (chunk) => {
            partialText.current += chunk
            if (
              streamConversationRef.current ===
                (activeIdRef.current ?? 'draft') &&
              streamFlushTimer.current === null
            ) {
              streamFlushTimer.current = window.setTimeout(() => {
                streamFlushTimer.current = null
                setStreamText(partialText.current)
              }, 50)
            }
          },
        },
      )
    } catch (err) {
      result = {
        text: partialText.current,
        error: err instanceof Error ? err.message : 'Unknown error',
      }
    }

    const content = result.text || partialText.current
    const status = result.aborted
      ? 'aborted'
      : result.error
      ? 'error'
      : 'complete'

    if (status === 'error') {
      setError(result.error || t('error.failed'))
    }

    if (content || status === 'aborted') {
      const assistantMessage = createMessage({
        conversationId: streamConversationId,
        bookId,
        role: 'assistant',
        content,
        sources: assembled.sources,
        status,
        error: status === 'error' ? result.error : undefined,
      })

      if (streamConversationRef.current === (activeIdRef.current ?? 'draft')) {
        setMessages((prev) => [...prev, assistantMessage])
      }

      if (
        !localOnly &&
        !persistFailed &&
        conversationId &&
        !deletedConversations.current.has(conversationId)
      ) {
        try {
          await addMessage(assistantMessage)
          await touchConversation(conversationId)
          if (mounted.current) {
            setConversations((prev) => {
              const current = prev.find(
                (conversation) => conversation.id === conversationId,
              )
              if (!current) return prev
              return [
                { ...current, updatedAt: assistantMessage.createdAt },
                ...prev.filter(
                  (conversation) => conversation.id !== conversationId,
                ),
              ]
            })
          }
        } catch {
          setPersistFailed(true)
          setError(t('error.storage'))
        }
      }
    }

    if (chatAbort.current === abort) {
      clearStreamFlush()
      chatAbort.current = null
      streamConversationRef.current = null
      partialText.current = ''
      if (mounted.current) {
        setStreaming(false)
        setStreamText('')
        setStreamSources([])
      }
    }
    sendingRef.current = false
  }

  const handleRegenerate = () => {
    if (streaming || sendingRef.current || messages.length === 0) return
    let lastUserIdx = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === 'user') {
        lastUserIdx = i
        break
      }
    }
    if (lastUserIdx === -1) return
    const question = messages[lastUserIdx]!.content
    const priorHistory = messages.slice(0, lastUserIdx)
    void sendQuestion(question, priorHistory, true)
  }

  const handleGenerateDigest = async () => {
    const provider = resolveChatProvider(config)
    if (!provider) {
      setDigestError(t('error.no_provider'))
      return
    }
    if (!ready) {
      setDigestError(t('error.book_not_ready'))
      return
    }
    if (digestRunning) return

    const abort = new AbortController()
    digestAbort.current = abort
    setDigestRunning(true)
    setDigestError('')
    setDigestProgress({ phase: 'map', current: 0, total: 0 })

    try {
      const result = await generateBookDigest({
        tab,
        config: toChatProviderConfig(provider),
        signal: abort.signal,
        sectionLabel,
        onProgress: (progress) => {
          if (mounted.current) setDigestProgress(progress)
        },
      })
      if (!mounted.current) return
      setDigest(result)
      setDigestStale(false)
      setShowDigestPreview(true)
      await saveDigest(result)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      setDigestError(err instanceof Error ? err.message : t('digest.failed'))
    } finally {
      if (digestAbort.current === abort) {
        digestAbort.current = null
        if (mounted.current) setDigestRunning(false)
      }
    }
  }

  const handleCancelDigest = () => {
    digestAbort.current?.abort()
  }

  const digestStatus = () => {
    if (digestRunning) {
      const progress = digestProgress
      if (!progress || progress.total === 0) return t('digest.generating')
      if (progress.phase === 'reduce') {
        return t('digest.reduce_progress')
          .replace('{current}', String(progress.current))
          .replace('{total}', String(progress.total))
      }
      if (progress.phase === 'done') return t('digest.ready')
      return t('digest.map_progress')
        .replace('{current}', String(progress.current))
        .replace('{total}', String(progress.total))
    }
    if (digest) return digestStale ? t('digest.stale') : t('digest.ready')
    return ''
  }

  const canSend = ready && !streaming && input.trim().length > 0 && !loadingList

  const updateKbScope = (next: string[] | null) => {
    setKbScope(next)
    try {
      localStorage.setItem(`flow.kbScope.${bookId}`, JSON.stringify(next))
    } catch {
      // Ignore storage failures
    }
  }

  const isKbSelected = (id: string) => kbScope === null || kbScope.includes(id)

  const toggleKb = (id: string) => {
    const current = kbScope ?? scopeKBs.map((kb) => kb.id)
    const next = current.includes(id)
      ? current.filter((value) => value !== id)
      : [...current, id]
    updateKbScope(next.length === scopeKBs.length ? null : next)
  }

  const selectedKbCount =
    kbScope === null
      ? scopeKBs.length
      : kbScope.filter((id) => scopeKBs.some((kb) => kb.id === id)).length
  const effectiveKbIds = kbScope ?? undefined
  const kbScopeLabel =
    selectedKbCount === scopeKBs.length
      ? t('kb_scope.all')
      : t('kb_scope.count')
          .replace('{selected}', String(selectedKbCount))
          .replace('{total}', String(scopeKBs.length))

  const handleJump = useCallback(
    (source: BookChatSource) => {
      if (source.kind !== 'book' && source.kind !== 'chapter') return
      if (!source.href) return
      // In drawer mode, keep chat open so user can jump and read side-by-side!
      if (layoutMode === 'modal' || mobile) {
        handleClose()
      }
      tab.display(source.href)
    },
    [handleClose, layoutMode, mobile, tab],
  )

  let lastUserQuestion: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'user') {
      lastUserQuestion = message.content
      break
    }
  }

  const sourceLabel = useCallback(
    (source: BookChatSource) => {
      if (source.kind === 'knowledge_base') {
        return source.kbName || t('source.knowledge_base')
      }
      if (source.kind === 'digest') return t('source.digest')
      return source.label
    },
    [t],
  )

  const activePresetId: SystemPromptPresetId =
    config.systemPromptPreset ?? 'default'

  const suggestedPrompts =
    activePresetId === 'lacan'
      ? [
          '梳理本章涉及的实在界 / 象征界 / 想象界（RSI）与能指结构',
          '辨析本章核心拉康术语（附法文原词）及其临床意义',
          '结合知识库词条，拆解本章最晦涩的核心段落',
          '本章在拉康早/中/晚期思想演变中处于什么位置？',
        ]
      : activePresetId === 'freud_clinic'
      ? [
          '从地形学、动力学与经济学三维拆解本章核心机制',
          '辨析本章涉及的核心德文/临床术语与防御机制',
          '结合知识库资料，说明本章临床观察与理论假说的关系',
          '本章观点与后世客体关系或拉康学派有何分歧？',
        ]
      : activePresetId === 'continental_phil' ||
        activePresetId === 'text_exegesis' ||
        activePresetId === 'dialectic_socratic'
      ? [
          '重构本章的核心问题意识、论证前提与关键转折',
          '界定本章最核心的哲学范畴（附原词）及其思想史对话对象',
          '对本章最难理解的关键论证做逐层细读拆解',
          '这段论述内部存在哪些张力或值得进一步追问的哲学问题？',
        ]
      : [t('suggest.1'), t('suggest.2'), t('suggest.3'), t('suggest.4')]

  const isDrawer = layoutMode === 'drawer' && !mobile
  const showDesktopSidebar = !isDrawer || showHistoryInDrawer

  return (
    <>
      <Overlay
        className={clsx(
          '!z-[51]',
          isDrawer ? '!bg-black/5' : '!bg-black/30 backdrop-blur-[1px]',
        )}
        onMouseDown={isDrawer ? undefined : handleClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('title')}
        className={clsx(
          'bg-surface text-on-surface-variant border-outline-variant/60 fixed z-[51] flex select-text flex-col overflow-hidden border transition-all duration-200',
          isDrawer
            ? 'shadow-4 inset-y-0 right-0 w-[min(100vw,36rem)] border-y-0 border-r-0'
            : 'shadow-4 left-1/2 top-1/2 h-[min(86vh,46rem)] w-[min(calc(100vw-1.5rem),60rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl',
        )}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="border-outline-variant/50 bg-surface1 flex items-center gap-2 border-b px-3.5 py-2.5">
          {isDrawer && (
            <IconButton
              title={t('history')}
              Icon={MdHistory}
              size={19}
              className={
                showHistoryInDrawer
                  ? 'bg-primary-container text-on-primary-container'
                  : 'text-outline hover:text-on-surface'
              }
              onClick={() => setShowHistoryInDrawer((v) => !v)}
            />
          )}
          <div className="bg-primary-container text-on-primary-container flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
            <MdAutoAwesome size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="typescale-title-small text-on-surface font-semibold leading-tight">
              {t('title')}
            </div>
            <div
              className="typescale-body-small text-outline truncate"
              title={tab.title}
            >
              {tab.title.replace(/\.(epub|pdf)$/i, '')}
            </div>
          </div>

          <div className="flex items-center gap-1">
            <IconButton
              title={t('new')}
              Icon={MdAdd}
              size={19}
              className="text-outline hover:text-on-surface"
              onClick={handleNew}
            />
            <IconButton
              title={t('export')}
              Icon={MdDownload}
              size={18}
              className="text-outline hover:text-on-surface"
              disabled={messages.length === 0}
              onClick={handleExport}
            />
            {!mobile && (
              <IconButton
                title={isDrawer ? t('modal_mode') : t('drawer_mode')}
                Icon={isDrawer ? MdOpenInFull : MdViewSidebar}
                size={18}
                className="text-outline hover:text-on-surface"
                onClick={toggleLayoutMode}
              />
            )}
            {isDev && (
              <button
                type="button"
                className="typescale-label-small bg-surface-variant text-primary rounded-md px-2 py-1 font-medium disabled:opacity-50"
                disabled={!ready}
                onClick={() => setShowEval(true)}
              >
                Eval
              </button>
            )}
            <IconButton
              title={t('close')}
              Icon={MdClose}
              size={20}
              className="text-outline hover:text-on-surface"
              onClick={handleClose}
            />
          </div>
        </div>

        {/* Context & Controls Sub-toolbar */}
        <div className="border-outline-variant/40 bg-surface1 flex flex-wrap items-center gap-2 border-b px-3.5 py-1.5 text-xs">
          {/* Quick Academic Persona Lens Selector */}
          <div className="bg-surface-variant/80 text-on-surface-variant inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1.5">
            <MdPsychology size={14} className="text-primary shrink-0" />
            <select
              value={activePresetId}
              onChange={(e) => {
                const next = e.target.value as SystemPromptPresetId
                setConfig((prev) => ({
                  ...prev,
                  systemPromptPreset: next,
                  ...(next !== 'custom' ? { customSystemPrompt: '' } : {}),
                }))
              }}
              title={tAi('system_prompt.title')}
              className="text-on-surface bg-transparent text-xs font-medium outline-none ring-0 focus-visible:ring-0"
            >
              {SYSTEM_PROMPT_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {tAi(`persona.${preset.id}`)}
                </option>
              ))}
              <option value="custom">{tAi('persona.custom')}</option>
            </select>
          </div>

          {/* Digest pill controls */}
          <div className="flex items-center gap-1.5">
            {digestRunning ? (
              <div className="bg-primary-container/70 text-on-primary-container flex items-center gap-2 rounded-full px-2.5 py-0.5">
                <span className="bg-primary h-1.5 w-1.5 animate-ping rounded-full" />
                <span>{digestStatus()}</span>
                <button
                  type="button"
                  className="text-primary font-medium hover:underline"
                  onClick={handleCancelDigest}
                >
                  {t('digest.cancel')}
                </button>
              </div>
            ) : (
              <>
                {digest && (
                  <button
                    type="button"
                    onClick={() => setShowDigestPreview((v) => !v)}
                    className={clsx(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition-colors',
                      showDigestPreview
                        ? 'bg-primary text-on-primary'
                        : 'bg-primary-container/70 text-on-primary-container hover:bg-primary-container',
                    )}
                  >
                    <MdMenuBook size={13} />
                    <span>
                      {showDigestPreview ? t('digest.hide') : t('digest.view')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="text-primary hover:bg-primary/10 inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors disabled:opacity-50"
                  onClick={() => void handleGenerateDigest()}
                  disabled={!ready}
                >
                  <MdAutoAwesome size={13} />
                  <span>
                    {digest ? t('digest.regenerate') : t('digest.generate')}
                  </span>
                </button>
                {digestStale && (
                  <span className="text-error text-[11px]">
                    ({t('digest.stale')})
                  </span>
                )}
              </>
            )}
          </div>

          {/* Knowledge Base scope dropdown */}
          {scopeKBs.length > 0 && (
            <details className="relative ml-auto">
              <summary
                className="bg-surface-variant/80 text-on-surface-variant hover:bg-surface-variant inline-flex cursor-pointer list-none items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition-colors [&::-webkit-details-marker]:hidden"
                title={t('kb_scope.title')}
              >
                <MdLibraryBooks size={13} className="text-primary" />
                <span>{kbScopeLabel}</span>
              </summary>
              <div className="bg-surface shadow-3 border-outline-variant/70 absolute right-0 top-full z-20 mt-1.5 w-64 rounded-xl border p-2.5">
                <div className="border-outline-variant/40 mb-2 flex items-center justify-between border-b pb-1.5">
                  <span className="typescale-label-small text-outline font-medium">
                    {t('kb_scope.title')}
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="typescale-body-small text-primary hover:underline"
                      onClick={() => updateKbScope(null)}
                    >
                      {t('kb_scope.all_action')}
                    </button>
                    <button
                      type="button"
                      className="typescale-body-small text-outline hover:text-on-surface hover:underline"
                      onClick={() => updateKbScope([])}
                    >
                      {t('kb_scope.none_action')}
                    </button>
                  </div>
                </div>
                <div className="scroll max-h-56 space-y-1 overflow-y-auto">
                  {scopeKBs.map((kb) => (
                    <label
                      key={kb.id}
                      className="typescale-body-small hover:bg-surface-variant/60 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1"
                    >
                      <input
                        type="checkbox"
                        checked={isKbSelected(kb.id)}
                        onChange={() => toggleKb(kb.id)}
                        className="accent-primary"
                      />
                      <span className="text-on-surface truncate">
                        {kb.name}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </details>
          )}
        </div>

        {/* Collapsible Digest Viewer */}
        {showDigestPreview && digest && (
          <div className="border-outline-variant/50 bg-surface1 max-h-56 shrink-0 overflow-y-auto border-b px-4 py-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="typescale-label-medium text-primary flex items-center gap-1 font-semibold">
                <MdMenuBook size={14} />
                {t('source.digest')}
              </span>
              <div className="flex items-center gap-2">
                <CopyButton
                  text={digest.text}
                  label={t('copy')}
                  copiedLabel={t('copied')}
                />
                <button
                  type="button"
                  onClick={() => setShowDigestPreview(false)}
                  className="text-outline hover:text-on-surface"
                >
                  <MdClose size={15} />
                </button>
              </div>
            </div>
            <div className="typescale-body-small text-on-surface leading-relaxed">
              <Markdown content={digest.text} />
            </div>
          </div>
        )}

        {digestError && (
          <div className="bg-error-container/50 text-error typescale-body-small px-4 py-1.5">
            {digestError}
          </div>
        )}

        {/* Main Body */}
        <div className="relative flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Desktop / Drawer History Sidebar */}
          {showDesktopSidebar && (
            <aside
              className={clsx(
                'border-outline-variant/50 bg-surface1 shrink-0 flex-col border-r p-2.5',
                isDrawer
                  ? 'bg-surface shadow-3 absolute inset-y-0 left-0 z-10 flex w-60'
                  : 'hidden sm:flex sm:w-56',
              )}
            >
              <Button
                variant="secondary"
                compact
                className="mb-2 w-full justify-center"
                onClick={handleNew}
              >
                <MdAdd size={16} />
                {t('new')}
              </Button>
              <input
                value={conversationQuery}
                onChange={(event) => setConversationQuery(event.target.value)}
                placeholder={t('search_conversations')}
                className="bg-surface ring-outline-variant/70 focus:ring-primary typescale-body-small mb-2 w-full rounded-lg px-2.5 py-1.5 outline-none ring-1"
              />
              <div className="scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                {loadingList ? (
                  <div className="typescale-body-small text-outline px-2 py-2">
                    {t('loading')}
                  </div>
                ) : conversations.length === 0 ? (
                  <div className="typescale-body-small text-outline px-2 py-2">
                    {t('empty')}
                  </div>
                ) : filteredConversations.length === 0 ? (
                  <div className="typescale-body-small text-outline px-2 py-2">
                    {t('no_matches')}
                  </div>
                ) : (
                  filteredConversations.map((conversation) => (
                    <div
                      key={conversation.id}
                      className={clsx(
                        'group flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition-colors',
                        conversation.id === activeId
                          ? 'bg-primary-container text-on-primary-container font-medium'
                          : 'hover:bg-surface-variant/70 text-on-surface-variant',
                      )}
                    >
                      <button
                        type="button"
                        className="typescale-body-small min-w-0 flex-1 truncate text-left"
                        title={`${conversation.title} · ${t('rename_hint')}`}
                        onClick={() => handleSelect(conversation.id)}
                        onDoubleClick={() =>
                          void handleRename(conversation.id, conversation.title)
                        }
                      >
                        {conversation.title}
                      </button>
                      <IconButton
                        title={t('delete')}
                        Icon={MdDelete}
                        size={14}
                        className="opacity-0 transition-opacity group-hover:opacity-100"
                        onClick={() => void handleDelete(conversation.id)}
                      />
                    </div>
                  ))
                )}
              </div>
            </aside>
          )}

          {/* Chat Column */}
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Mobile conversation strip */}
            <div className="border-outline-variant/40 flex shrink-0 gap-1.5 overflow-x-auto border-b p-2 sm:hidden">
              <button
                type="button"
                className="bg-surface-variant typescale-body-small flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1"
                onClick={handleNew}
              >
                <MdAdd size={14} />
                {t('new')}
              </button>
              {conversations.map((conversation) => (
                <div
                  key={conversation.id}
                  className={clsx(
                    'flex max-w-[12rem] shrink-0 items-center rounded-lg',
                    conversation.id === activeId
                      ? 'bg-primary-container text-on-primary-container'
                      : 'bg-surface-variant/70',
                  )}
                >
                  <button
                    type="button"
                    className="typescale-body-small min-w-0 truncate px-2.5 py-1"
                    onClick={() => handleSelect(conversation.id)}
                  >
                    {conversation.title}
                  </button>
                  <button
                    type="button"
                    className="shrink-0 pr-1.5"
                    title={t('delete')}
                    onClick={() => void handleDelete(conversation.id)}
                  >
                    <MdDelete size={12} />
                  </button>
                </div>
              ))}
            </div>

            {/* Messages Scroll Area */}
            <div
              ref={scrollRef}
              className="scroll min-h-0 flex-1 overflow-y-auto px-4 py-4"
              onScroll={(event) => {
                const element = event.currentTarget
                stickToBottom.current =
                  element.scrollHeight -
                    element.scrollTop -
                    element.clientHeight <
                  80
              }}
            >
              {loadingMessages ? (
                <div className="typescale-body-small text-outline py-8 text-center">
                  {t('loading')}
                </div>
              ) : messages.length === 0 && !streaming ? (
                <div className="mx-auto flex max-w-md flex-col items-center py-6 text-center">
                  <div className="bg-primary-container/80 text-on-primary-container mb-3 flex h-12 w-12 items-center justify-center rounded-2xl">
                    <MdQuestionAnswer size={24} />
                  </div>
                  <div className="typescale-title-medium text-on-surface font-semibold">
                    {t('title')}
                  </div>
                  <p className="typescale-body-small text-on-surface-variant mt-1.5 leading-relaxed">
                    {ready ? t('welcome') : t('book_not_ready')}
                  </p>
                  {ready && (
                    <div className="mt-5 grid w-full grid-cols-1 gap-2 text-left">
                      {suggestedPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void sendQuestion(prompt)}
                          className="bg-surface1 hover:bg-primary-container/40 border-outline-variant/50 hover:border-primary/40 text-on-surface typescale-body-small flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left transition-all"
                        >
                          <MdAutoAwesome
                            size={15}
                            className="text-primary shrink-0"
                          />
                          <span className="leading-snug">{prompt}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {messages.map((message, idx) => (
                    <MessageBubble
                      key={message.id}
                      message={message}
                      isLast={idx === messages.length - 1 && !streaming}
                      sourceLabel={sourceLabel}
                      stoppedLabel={t('answer.stopped')}
                      errorLabel={t('answer.error')}
                      sourcesLabel={t('sources')}
                      pageLabel={t('source.page')}
                      copyLabel={t('copy')}
                      copiedLabel={t('copied')}
                      regenerateLabel={t('regenerate')}
                      jumpLabel={t('source.jump')}
                      onJump={handleJump}
                      onRegenerate={handleRegenerate}
                    />
                  ))}

                  {streaming &&
                    streamConversationRef.current ===
                      (activeIdRef.current ?? 'draft') && (
                      <div className="flex justify-start">
                        <div className="bg-surface1 border-outline-variant/50 text-on-surface typescale-body-medium max-w-[92%] break-words rounded-2xl rounded-tl-sm border px-3.5 py-2.5 shadow-sm">
                          {streamText ? (
                            <div className="text-[13.5px]">
                              <Markdown content={streamText} />
                            </div>
                          ) : (
                            <div className="text-outline flex items-center gap-2 text-xs">
                              <span className="bg-primary h-2 w-2 animate-ping rounded-full" />
                              <span>{t('loading')}</span>
                            </div>
                          )}
                          <span className="bg-primary ml-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm align-middle" />
                          {streamSources.length > 0 && (
                            <SourcesList
                              sources={streamSources}
                              sourceLabel={sourceLabel}
                              label={t('sources')}
                              pageLabel={t('source.page')}
                              jumpLabel={t('source.jump')}
                              onJump={handleJump}
                            />
                          )}
                        </div>
                      </div>
                    )}
                </div>
              )}
            </div>

            {(error || persistFailed) && (
              <div className="bg-error-container/50 text-error typescale-body-small mx-3 mb-2 rounded-lg px-3 py-1.5">
                {error || t('error.storage')}
              </div>
            )}

            {/* Input Composer */}
            <div className="border-outline-variant/50 bg-surface1 shrink-0 border-t p-3">
              <div className="bg-surface ring-outline-variant/80 focus-within:ring-primary flex items-end gap-2 rounded-xl p-1.5 pl-3 ring-1 transition-shadow focus-within:ring-2">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      void sendQuestion()
                    }
                  }}
                  maxLength={MAX_INPUT_CHARS}
                  rows={1}
                  disabled={!ready}
                  placeholder={t('placeholder')}
                  className="scroll typescale-body-medium text-on-surface placeholder:text-outline/60 max-h-[140px] min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[13.5px] leading-relaxed outline-none"
                />
                {streaming ? (
                  <Button
                    variant="secondary"
                    compact
                    className="shrink-0 rounded-lg"
                    onClick={stopChat}
                  >
                    <MdStop size={16} />
                    {t('stop')}
                  </Button>
                ) : (
                  <Button
                    compact
                    className="shrink-0 rounded-lg"
                    disabled={!canSend}
                    onClick={() => void sendQuestion()}
                  >
                    <MdSend size={15} />
                    {t('send')}
                  </Button>
                )}
              </div>
              <div className="text-outline mt-1 flex items-center justify-between px-1 text-[11px]">
                <span>{t('input_hint')}</span>
                {input.length > 0 && (
                  <span className="font-mono tabular-nums">
                    {input.length}/{MAX_INPUT_CHARS}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {isDev && showEval && (
        <RetrievalEvalPanel
          tab={tab}
          sectionLabel={sectionLabel}
          lastQuestion={lastUserQuestion}
          kbIds={effectiveKbIds}
          onClose={() => setShowEval(false)}
        />
      )}
    </>
  )
}

interface MessageBubbleProps {
  message: BookChatMessage
  isLast: boolean
  sourceLabel: (source: BookChatSource) => string
  sourcesLabel: string
  stoppedLabel: string
  errorLabel: string
  pageLabel: string
  copyLabel: string
  copiedLabel: string
  regenerateLabel: string
  jumpLabel: string
  onJump: (source: BookChatSource) => void
  onRegenerate: () => void
}

const MessageBubble = memo(function MessageBubble({
  message,
  isLast,
  sourceLabel,
  sourcesLabel,
  stoppedLabel,
  errorLabel,
  pageLabel,
  copyLabel,
  copiedLabel,
  regenerateLabel,
  jumpLabel,
  onJump,
  onRegenerate,
}: MessageBubbleProps) {
  const isUser = message.role === 'user'
  return (
    <div className={clsx('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={clsx(
          'typescale-body-medium max-w-[92%] break-words rounded-2xl px-3.5 py-2.5 text-[13.5px]',
          isUser
            ? 'bg-primary text-on-primary whitespace-pre-wrap rounded-tr-sm shadow-sm'
            : 'bg-surface1 border-outline-variant/50 text-on-surface rounded-tl-sm border shadow-sm',
        )}
      >
        {isUser ? message.content : <Markdown content={message.content} />}
        {message.status === 'aborted' && (
          <div className="typescale-body-small text-outline mt-1.5 italic">
            {stoppedLabel}
          </div>
        )}
        {message.status === 'error' && (
          <div className="typescale-body-small text-error mt-1.5">
            {message.error || errorLabel}
          </div>
        )}
        {message.sources && message.sources.length > 0 && (
          <SourcesList
            sources={message.sources}
            sourceLabel={sourceLabel}
            label={sourcesLabel}
            pageLabel={pageLabel}
            jumpLabel={jumpLabel}
            onJump={onJump}
          />
        )}
        {!isUser && (
          <div className="border-outline-variant/30 mt-2 flex items-center justify-end gap-3 border-t pt-1.5">
            {isLast && (
              <button
                type="button"
                onClick={onRegenerate}
                className="text-outline hover:text-on-surface typescale-body-small flex items-center gap-1 transition-colors"
              >
                <MdRefresh size={14} />
                <span>{regenerateLabel}</span>
              </button>
            )}
            <CopyButton
              text={message.content}
              label={copyLabel}
              copiedLabel={copiedLabel}
            />
          </div>
        )}
      </div>
    </div>
  )
})

interface CopyButtonProps {
  text: string
  label: string
  copiedLabel: string
}

const CopyButton: React.FC<CopyButtonProps> = ({
  text,
  label,
  copiedLabel,
}) => {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const element = document.createElement('textarea')
        element.value = text
        element.style.position = 'fixed'
        element.style.opacity = '0'
        document.body.appendChild(element)
        element.select()
        document.execCommand('copy')
        element.remove()
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard access can be denied
    }
  }

  return (
    <button
      type="button"
      title={copied ? copiedLabel : label}
      aria-label={copied ? copiedLabel : label}
      onClick={() => void handleCopy()}
      className={clsx(
        'typescale-body-small flex items-center gap-1 transition-colors',
        copied
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-outline hover:text-on-surface',
      )}
    >
      {copied ? <MdCheck size={14} /> : <MdContentCopy size={14} />}
      <span>{copied ? copiedLabel : label}</span>
    </button>
  )
}

interface SourcesListProps {
  sources: BookChatSource[]
  sourceLabel: (source: BookChatSource) => string
  label: string
  pageLabel: string
  jumpLabel: string
  onJump: (source: BookChatSource) => void
}

const SourcesList: React.FC<SourcesListProps> = ({
  sources,
  sourceLabel,
  label,
  pageLabel,
  jumpLabel,
  onJump,
}) => (
  <div className="border-outline-variant/40 mt-2.5 border-t pt-2">
    <div className="typescale-label-small text-outline mb-1.5 font-medium">
      {label}
    </div>
    <div className="flex flex-wrap gap-1.5">
      {sources.map((source, index) => {
        const jumpable =
          (source.kind === 'book' || source.kind === 'chapter') && !!source.href
        const Icon =
          source.kind === 'knowledge_base'
            ? MdLibraryBooks
            : source.kind === 'digest'
            ? MdAutoAwesome
            : MdMenuBook

        const content = (
          <>
            <span className="bg-primary/10 text-primary rounded px-1 font-mono text-[10px] font-semibold">
              {index + 1}
            </span>
            <Icon size={12} className="text-outline shrink-0" />
            <span className="max-w-[160px] truncate">
              {sourceLabel(source)}
            </span>
            {source.kind === 'knowledge_base' && source.pageNumber ? (
              <span className="text-outline shrink-0">
                · {pageLabel} {source.pageNumber}
              </span>
            ) : null}
            {source.kind === 'knowledge_base' &&
            source.similarity !== undefined ? (
              <span className="text-primary shrink-0 font-mono text-[10px]">
                {Math.round(source.similarity * 100)}%
              </span>
            ) : null}
          </>
        )

        const pillClass =
          'bg-surface-variant/70 text-on-surface-variant border-outline-variant/50 inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] transition-colors'

        return jumpable ? (
          <button
            key={`${source.kind}-${index}`}
            type="button"
            className={clsx(
              pillClass,
              'hover:border-primary/50 hover:bg-primary-container/40 hover:text-on-surface cursor-pointer',
            )}
            title={jumpLabel}
            onClick={() => onJump(source)}
          >
            {content}
          </button>
        ) : (
          <span key={`${source.kind}-${index}`} className={pillClass}>
            {content}
          </span>
        )
      })}
    </div>
  </div>
)

export default BookChat
