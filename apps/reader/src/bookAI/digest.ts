import type { ChatProviderConfig } from '../aiConfig'
import type { DocumentTab } from '../models'
import { summarizeText } from '../utils/summarize'

import {
  DIGEST_FINAL_PROMPT,
  DIGEST_MAP_PROMPT,
  DIGEST_REDUCE_PROMPT,
} from './prompt'
import { getBookFingerprint, getDocumentSections } from './text'
import type { BookDigest, BookSectionText, DigestProgress } from './types'

const TARGET_UNIT_CHARS = 12000
const MAX_UNITS = 200
const REDUCE_INPUT_CHARS = 12000
const MAX_REDUCE_ROUNDS = 6
const FINAL_INPUT_CHARS = 24000

interface DigestUnit {
  label: string
  text: string
}

export interface GenerateDigestOptions {
  tab: DocumentTab
  config: ChatProviderConfig
  signal: AbortSignal
  sectionLabel: (zeroBasedIndex: number) => string
  onProgress?: (progress: DigestProgress) => void
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
}

function splitLongText(text: string, limit: number): string[] {
  const pieces: string[] = []
  let current = ''

  const flush = () => {
    if (current.trim()) pieces.push(current)
    current = ''
  }

  for (const paragraph of text.split(/\n{2,}/)) {
    if (paragraph.length > limit) {
      flush()
      for (let i = 0; i < paragraph.length; i += limit) {
        pieces.push(paragraph.slice(i, i + limit))
      }
    } else if (current.length + paragraph.length + 2 <= limit) {
      current += (current ? '\n\n' : '') + paragraph
    } else {
      flush()
      current = paragraph
    }
  }
  flush()
  return pieces
}

function buildUnits(sections: BookSectionText[]): DigestUnit[] {
  const totalChars = sections.reduce(
    (total, section) => total + section.text.length,
    0,
  )
  const unitSize = Math.max(
    TARGET_UNIT_CHARS,
    Math.ceil(totalChars / MAX_UNITS),
  )

  const units: DigestUnit[] = []
  let current: { text: string; first: string; last: string } | null = null

  const flush = () => {
    if (current && current.text.trim()) {
      units.push({
        label:
          current.first === current.last
            ? current.first
            : `${current.first} – ${current.last}`,
        text: current.text,
      })
    }
    current = null
  }

  for (const section of sections) {
    if (!section.text.trim()) continue
    const pieces =
      section.text.length > unitSize
        ? splitLongText(section.text, unitSize)
        : [section.text]

    for (const piece of pieces) {
      if (!current) {
        current = {
          text: piece,
          first: section.label,
          last: section.label,
        }
      } else if (current.text.length + piece.length + 2 <= unitSize) {
        current.text += `\n\n${piece}`
        current.last = section.label
      } else {
        flush()
        current = {
          text: piece,
          first: section.label,
          last: section.label,
        }
      }
    }
  }
  flush()

  return units.slice(0, MAX_UNITS)
}

async function mapPool<T, R>(
  items: T[],
  limit: number,
  signal: AbortSignal,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0

  const worker = async () => {
    while (next < items.length) {
      throwIfAborted(signal)
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index]!, index)
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker(),
  )
  await Promise.all(workers)
  return results
}

export async function generateBookDigest(
  opts: GenerateDigestOptions,
): Promise<BookDigest> {
  const { tab, config, signal, onProgress } = opts
  const sections = await getDocumentSections(tab, opts.sectionLabel, signal)
  if (!sections || sections.length === 0) {
    throw new Error('Book has no extractable text')
  }

  const { fingerprint, sectionCount, totalChars } = getBookFingerprint(sections)
  const units = buildUnits(sections)
  if (units.length === 0) throw new Error('Book has no extractable text')

  let completed = 0
  let failed = 0
  const summaries = await mapPool(units, 2, signal, async (unit) => {
    const result = await summarizeText(
      unit.text,
      config,
      undefined,
      DIGEST_MAP_PROMPT,
      signal,
    )
    completed++
    if (result.error || !result.text.trim()) {
      failed++
      onProgress?.({
        phase: 'map',
        current: completed,
        total: units.length,
        failed,
      })
      return ''
    }
    onProgress?.({
      phase: 'map',
      current: completed,
      total: units.length,
      failed,
    })
    return result.text.trim()
  })

  throwIfAborted(signal)

  let parts = summaries.filter((summary) => summary.length > 0)
  if (parts.length === 0) {
    throw new Error('All digest summaries failed')
  }

  let round = 0
  while (
    parts.join('\n\n').length > REDUCE_INPUT_CHARS &&
    round < MAX_REDUCE_ROUNDS
  ) {
    const groups: string[] = []
    let current = ''
    for (const part of parts) {
      if (current && current.length + part.length + 2 > REDUCE_INPUT_CHARS) {
        groups.push(current)
        current = part
      } else {
        current += (current ? '\n\n' : '') + part
      }
    }
    if (current) groups.push(current)
    if (groups.length <= 1) break

    let reducedCount = 0
    const reduced = await mapPool(groups, 2, signal, async (group) => {
      const result = await summarizeText(
        group,
        config,
        undefined,
        DIGEST_REDUCE_PROMPT,
        signal,
      )
      reducedCount++
      onProgress?.({
        phase: 'reduce',
        current: reducedCount,
        total: groups.length,
      })
      return result.error || !result.text.trim() ? '' : result.text.trim()
    })

    throwIfAborted(signal)
    const next = reduced.filter((summary) => summary.length > 0)
    if (next.length === 0) throw new Error('Digest reduction failed')
    parts = next
    round++
  }

  const combined = parts.join('\n\n')
  const finalInput =
    combined.length > FINAL_INPUT_CHARS
      ? combined.slice(0, FINAL_INPUT_CHARS)
      : combined

  const finalResult = await summarizeText(
    finalInput,
    config,
    undefined,
    DIGEST_FINAL_PROMPT,
    signal,
  )
  throwIfAborted(signal)
  if (finalResult.error) throw new Error(finalResult.error)
  const text = finalResult.text.trim()
  if (!text) throw new Error('Empty digest')

  onProgress?.({
    phase: 'done',
    current: units.length,
    total: units.length,
    failed,
  })

  const now = Date.now()
  return {
    bookId: tab.book.id,
    text,
    fingerprint,
    sectionCount,
    totalChars,
    modelName: config.modelName,
    createdAt: now,
    updatedAt: now,
  }
}
