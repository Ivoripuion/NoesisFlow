import type { EmbeddingProviderConfig } from '../aiConfig'
import type { DocumentTab } from '../models'
import type { SystemPromptPresetId } from '../promptPresets'
import type { PresetDictionaryId } from '../utils/presetDicts'
import type { RAGResult } from '../utils/rag'
import type { ChatMessageInput } from '../utils/stream'

import { countOccurrences, termWeight, tokenizeQuery } from './keywords'
import { CONTEXT_BUDGET, buildSystemPrompt, buildUserPrompt } from './prompt'
import { getBookFingerprint, getDocumentSections } from './text'
import type {
  BookChatMessage,
  BookChatSource,
  BookDigest,
  BookSectionText,
} from './types'

/** Keep sections scoring at least this fraction of the best match. */
const BOOK_HIT_RELATIVE_THRESHOLD = 0.35

export class BookChatNotReadyError extends Error {
  constructor() {
    super('Book text is not ready')
    this.name = 'BookChatNotReadyError'
  }
}

export interface AssembleContextInput {
  tab: DocumentTab
  question: string
  history: BookChatMessage[]
  digest: BookDigest | null
  embeddingConfig: EmbeddingProviderConfig | null
  ragEnabled: boolean
  contextLength: number
  sectionLabel: (zeroBasedIndex: number) => string
  /** Restrict retrieval to these KB ids. Undefined means all enabled KBs. */
  kbIds?: string[]
  /** Optional scholarly persona / domain system prompt. */
  systemPrompt?: string
  /** Active AI System Prompt preset id for context-aware dictionary disambiguation. */
  systemPromptPreset?: SystemPromptPresetId
  /** Enabled built-in preset scholarly dictionaries for automatic grounding. */
  enabledPresetDicts?: PresetDictionaryId[]
  /** Dev/eval override; defaults to hybrid in the chat UI. */
  retrievalMode?: 'hybrid' | 'vector' | 'keyword'
}

export interface AssembledPrompt {
  messages: ChatMessageInput[]
  sources: BookChatSource[]
  stats: {
    chapterChars: number
    bookHitChars: number
    kbChars: number
    digestChars: number
    historyMessages: number
    kbMode: 'hybrid' | 'vector' | 'keyword' | 'skipped'
  }
}

interface PendingBlock {
  source: BookChatSource
  text: string
}

interface WindowRange {
  start: number
  end: number
}

function extractWindows(
  text: string,
  terms: string[],
  limit: number,
  lower = text.toLowerCase(),
): string[] {
  const ranges: WindowRange[] = []

  for (const term of terms) {
    let position = lower.indexOf(term)
    let found = 0
    while (position !== -1 && found < 2) {
      ranges.push({
        start: Math.max(0, position - CONTEXT_BUDGET.snippetBefore),
        end: Math.min(
          text.length,
          position + term.length + CONTEXT_BUDGET.snippetAfter,
        ),
      })
      found++
      position = lower.indexOf(term, position + term.length)
    }
  }

  if (ranges.length === 0) return []

  ranges.sort((a, b) => a.start - b.start)
  const merged: WindowRange[] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end + 80) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }

  return merged
    .slice(0, limit)
    .map((range) => text.slice(range.start, range.end))
}

function scoreSection(
  text: string,
  terms: string[],
  idf: Map<string, number>,
  lower = text.toLowerCase(),
): number {
  if (terms.length === 0) return 0
  let score = 0
  for (const term of terms) {
    const hits = countOccurrences(lower, term)
    if (hits > 0) {
      score += Math.min(hits, 4) * termWeight(term) * (idf.get(term) ?? 1)
    }
  }
  return score
}

/**
 * Inverse document frequency across sections. Common terms (e.g. a word used
 * everywhere in the book) contribute less than distinctive terms.
 */
function buildTermIdf(
  sections: BookSectionText[],
  terms: string[],
): Map<string, number> {
  const idf = new Map<string, number>()
  for (const term of terms) {
    let df = 0
    for (const section of sections) {
      const lower = section.lower ?? section.text.toLowerCase()
      if (lower.includes(term)) df++
    }
    idf.set(term, Math.log(1 + sections.length / (1 + df)))
  }
  return idf
}

function cap(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}

function buildChapterText(section: BookSectionText, terms: string[]): string {
  const budget = CONTEXT_BUDGET.currentChapter
  if (section.text.length <= budget) return section.text

  const windows = extractWindows(section.text, terms, 2, section.lower)
  const head = section.text.slice(0, 6000)
  const tail = section.text.slice(-3000)
  const parts = [head, ...windows, tail].filter(Boolean)
  return cap(parts.join('\n…\n'), budget)
}

function buildHistory(history: BookChatMessage[]): ChatMessageInput[] {
  const usable = history.filter(
    (message) =>
      (message.role === 'user' || message.role === 'assistant') &&
      message.content.trim().length > 0,
  )

  const recent = usable.slice(-CONTEXT_BUDGET.historyMessages)
  const mapped: ChatMessageInput[] = recent.map((message) => ({
    role: message.role,
    content:
      message.role === 'assistant'
        ? cap(message.content.replace(/\[\d+\]/g, '').trim(), 1500)
        : message.content,
  }))

  let total = mapped.reduce((sum, message) => sum + message.content.length, 0)
  while (total > CONTEXT_BUDGET.history && mapped.length > 0) {
    const removed = mapped.shift()
    total -= removed?.content.length ?? 0
  }
  return mapped
}

export async function assembleBookChatPrompt(
  input: AssembleContextInput,
): Promise<AssembledPrompt> {
  const { tab, question, digest, embeddingConfig, ragEnabled } = input
  const sections = await getDocumentSections(tab, input.sectionLabel)
  if (!sections || sections.length === 0) throw new BookChatNotReadyError()

  const terms = tokenizeQuery(question).all
  const currentIndex = tab.section?.index
  const current = sections.find((section) => section.index === currentIndex)
  const pending: PendingBlock[] = []

  let chapterChars = 0
  if (current) {
    const text = buildChapterText(current, terms)
    if (text) {
      chapterChars = text.length
      pending.push({
        source: {
          kind: 'chapter',
          label: current.label,
          sectionIndex: current.index,
          href: current.href,
        },
        text,
      })
    }
  }

  let bookHitChars = 0
  if (terms.length > 0 && bookHitChars < CONTEXT_BUDGET.bookHits) {
    const idf = buildTermIdf(sections, terms)
    const definitionIntent =
      /定义|释义|含义|意思|什么意思|define|definition|defined|what is|meaning/i.test(
        question,
      )
    const scored = sections
      .filter((section) => section.index !== current?.index)
      .map((section) => {
        const label = section.label.toLowerCase()
        let labelBonus = 0
        for (const term of terms) {
          if (term.length >= 2 && label.includes(term)) {
            labelBonus += 3 + (idf.get(term) ?? 1) * 2
          }
        }
        return {
          section,
          score:
            scoreSection(section.text, terms, idf, section.lower) + labelBonus,
        }
      })
      .filter((item) => item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || a.section.text.length - b.section.text.length,
      )

    const topScore = scored[0]?.score ?? 0
    const selected =
      topScore > 0
        ? scored
            .filter(
              (item) => item.score >= topScore * BOOK_HIT_RELATIVE_THRESHOLD,
            )
            .slice(0, CONTEXT_BUDGET.bookHitSections)
        : []

    for (const { section } of selected) {
      const snippets = extractWindows(
        section.text,
        terms,
        CONTEXT_BUDGET.snippetsPerSection,
        section.lower,
      )
      if (snippets.length === 0) continue

      // Include the start of the section as well: definitions usually appear
      // near the beginning, outside the keyword windows.
      const labelMatched = terms.some(
        (term) =>
          term.length >= 2 && section.label.toLowerCase().includes(term),
      )
      const headSize = definitionIntent || labelMatched ? 800 : 400
      const head = section.text.slice(0, headSize)
      const text = cap([head, ...snippets].join('\n…\n'), 1400)
      const remaining = CONTEXT_BUDGET.bookHits - bookHitChars
      if (remaining <= 0) break

      const fitted = cap(text, remaining)
      bookHitChars += fitted.length
      pending.push({
        source: {
          kind: 'book',
          label: section.label,
          sectionIndex: section.index,
          href: section.href,
        },
        text: fitted,
      })
    }
  }

  let kbChars = 0
  let kbMode: 'hybrid' | 'vector' | 'keyword' | 'skipped' = 'skipped'
  if (ragEnabled) {
    try {
      const { searchKBHybrid, searchKBByKeywords, getKBNameMap } = await import(
        './kbSearch'
      )
      const mode = input.retrievalMode ?? 'hybrid'

      let results: RAGResult[]
      if (mode === 'vector') {
        const { searchKB } = await import('../utils/rag')
        results = await searchKB(
          question,
          embeddingConfig,
          CONTEXT_BUDGET.maxKBResults,
          input.kbIds,
        )
        kbMode = 'vector'
      } else if (mode === 'keyword') {
        results = await searchKBByKeywords(
          question,
          CONTEXT_BUDGET.maxKBResults,
          input.kbIds,
        )
        kbMode = 'keyword'
      } else {
        const hybrid = await searchKBHybrid(
          question,
          embeddingConfig,
          CONTEXT_BUDGET.maxKBResults,
          input.kbIds,
        )
        results = hybrid.results
        kbMode = hybrid.mode
      }

      if (results.length > 0) {
        const names = await getKBNameMap()
        const perResult = Math.min(input.contextLength || 1000, 1500)
        for (const result of results) {
          const remaining = CONTEXT_BUDGET.kb - kbChars
          if (remaining <= 0) break
          const text = cap(result.text, Math.min(perResult, remaining))
          if (!text) continue
          kbChars += text.length
          const kbName = result.kbId ? names.get(result.kbId) : undefined
          pending.push({
            source: {
              kind: 'knowledge_base',
              label: kbName || 'Knowledge base',
              kbId: result.kbId,
              kbName,
              pageNumber: result.pageNumber,
              similarity: result.similarity,
              vectorSimilarity: result.vectorSimilarity,
              keywordScore: result.keywordScore,
            },
            text,
          })
        }
      }
    } catch (error) {
      console.log('[BookChat] Knowledge base retrieval failed', error)
    }
  }

  // Built-in preset scholarly dictionaries auto-grounding (Evans Lacanian + Western Philosophy)
  if (!input.enabledPresetDicts || input.enabledPresetDicts.length > 0) {
    try {
      const {
        ALL_PRESET_DICT_IDS,
        scanPresetDictsInText,
        formatEntryTermsLine,
      } = await import('../utils/presetDicts')
      const dictIds = input.enabledPresetDicts ?? ALL_PRESET_DICT_IDS
      const dictHits = await scanPresetDictsInText(question, dictIds, 3, {
        systemPromptPreset: input.systemPromptPreset,
        bookTitle: tab.title.replace(/\.(pdf|epub)$/i, ''),
        surroundingText: current?.text.slice(0, 1400),
        queryText: question,
      })
      for (const entry of dictHits) {
        const remaining = Math.max(0, CONTEXT_BUDGET.kb + 2000 - kbChars)
        if (remaining < 160) break
        const header = `${entry.zh} (${formatEntryTermsLine(entry)})`
        const sourceText = entry.body || entry.enBody || ''
        const excerpt = cap(sourceText, Math.min(900, remaining))
        kbChars += excerpt.length
        pending.push({
          source: {
            kind: 'knowledge_base',
            label: `${entry.dictShortTitle} · ${entry.zh}`,
            kbName: entry.dictTitle,
            pageNumber: entry.page,
          },
          text: `${header}\n${excerpt}`,
        })
      }
    } catch {
      // Preset dictionary assets optional
    }
  }

  let digestChars = 0
  if (digest) {
    const { fingerprint } = getBookFingerprint(sections)
    if (digest.fingerprint === fingerprint) {
      const text = cap(digest.text, CONTEXT_BUDGET.digest)
      if (text) {
        digestChars = text.length
        pending.push({
          source: { kind: 'digest', label: 'Book digest' },
          text,
        })
      }
    }
  }

  const history = buildHistory(input.history)
  const sources = pending.map((block) => block.source)
  const contextBlock = pending
    .map((block, i) => `[${i + 1}] ${block.source.label}\n${block.text}`)
    .join('\n\n')
  const toc = sections
    .map((section, i) => `${i + 1}. ${section.label}`)
    .join('\n')
    .slice(0, 3000)

  return {
    messages: [
      {
        role: 'system',
        content: buildSystemPrompt(tab.title, toc, input.systemPrompt),
      },
      ...history,
      { role: 'user', content: buildUserPrompt(question, contextBlock) },
    ],
    sources,
    stats: {
      chapterChars,
      bookHitChars,
      kbChars,
      digestChars,
      historyMessages: history.length,
      kbMode,
    },
  }
}
