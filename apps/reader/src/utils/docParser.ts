import type {
  ChunkingMode,
  EntryFallbackReason,
  KBSourceFormat,
} from '../knowledgeBase/types'

import { createPdfDocumentParams, loadPdfjs } from './pdfjsConfig'
import { normalizeExtractedText } from './textNormalize'

export interface DocumentPage {
  pageNumber: number
  text: string
  heading?: string
}

export type ChunkPreset = 'fine' | 'balanced' | 'long'

export const CHUNK_PRESETS: Record<
  ChunkPreset,
  { chunkSize: number; overlap: number }
> = {
  fine: { chunkSize: 450, overlap: 80 },
  balanced: { chunkSize: 800, overlap: 120 },
  long: { chunkSize: 1400, overlap: 180 },
}

export interface ChunkTextResult {
  chunks: { text: string; pageNumber: number }[]
  mode: ChunkingMode
  entryCount: number
  fallbackReason?: EntryFallbackReason
  sourceFormat?: KBSourceFormat
  chunkSize?: number
}

export interface ParseProgressOptions {
  signal?: AbortSignal
  onPageProgress?: (current: number, total: number) => void
}

const MAX_ENTRY_CHARS = 1500

export function detectSourceFormat(filename: string): KBSourceFormat {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.epub')) return 'epub'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown'
  return 'txt'
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
}

/**
 * Find the LAST clean sentence boundary within [minIdx, maxIdx] so chunks
 * never chop mid-sentence (fixes the old `match()` first-period bug).
 */
function findLastSentenceBoundary(
  text: string,
  minIdx: number,
  maxIdx: number,
): number {
  const clampedEnd = Math.min(text.length, maxIdx)
  const clampedStart = Math.max(0, minIdx)
  for (let i = clampedEnd - 1; i >= clampedStart; i--) {
    const ch = text[i]!
    if (ch === '。' || ch === '！' || ch === '？' || ch === '\n') {
      return i + 1
    }
    if (
      (ch === '.' || ch === '!' || ch === '?') &&
      (i + 1 >= text.length || /\s/.test(text[i + 1]!))
    ) {
      return i + 1
    }
  }
  // Fall back to last clause punctuation or whitespace
  for (let i = clampedEnd - 1; i >= clampedStart; i--) {
    const ch = text[i]!
    if (ch === '；' || ch === ';' || ch === '，' || ch === ',') {
      return i + 1
    }
  }
  for (let i = clampedEnd - 1; i >= clampedStart; i--) {
    if (/\s/.test(text[i]!)) return i + 1
  }
  return clampedEnd
}

/**
 * Split a single long text block into overlapping chunks respecting sentence boundaries.
 */
function splitLongBlock(
  text: string,
  pageNumber: number,
  chunkSize: number,
  overlap: number,
  prefix = '',
): { text: string; pageNumber: number }[] {
  const body = text.trim()
  if (!body) return []
  const effectiveMax = Math.max(180, chunkSize - prefix.length)

  if (body.length <= effectiveMax) {
    return [{ text: prefix ? `${prefix}\n${body}` : body, pageNumber }]
  }

  const out: { text: string; pageNumber: number }[] = []
  let start = 0
  while (start < body.length) {
    if (start + effectiveMax >= body.length) {
      const tail = body.slice(start).trim()
      if (tail) {
        out.push({ text: prefix ? `${prefix}\n${tail}` : tail, pageNumber })
      }
      break
    }

    const end = findLastSentenceBoundary(
      body,
      start + Math.floor(effectiveMax * 0.55),
      start + effectiveMax + 60,
    )
    const piece = body.slice(start, end).trim()
    if (piece) {
      out.push({ text: prefix ? `${prefix}\n${piece}` : piece, pageNumber })
    }

    const nextStart = Math.max(start + 1, end - overlap)
    if (nextStart >= body.length) break
    start = nextStart
  }

  return out
}

/**
 * Merge natural paragraphs cleanly up to `chunkSize`, keeping a trailing
 * overlap from the previous chunk when moving across paragraph boundaries.
 */
function chunkByParagraphs(
  pages: DocumentPage[],
  chunkSize: number,
  overlap: number,
): { text: string; pageNumber: number }[] {
  const chunks: { text: string; pageNumber: number }[] = []

  for (const page of pages) {
    const prefix = page.heading ? `[${page.heading}]` : ''
    const paragraphs = page.text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0)

    if (paragraphs.length === 0) continue

    let buf = ''
    const effectiveMax = Math.max(200, chunkSize - prefix.length)

    const flushBuf = () => {
      const trimmed = buf.trim()
      if (!trimmed) return
      chunks.push({
        text: prefix ? `${prefix}\n${trimmed}` : trimmed,
        pageNumber: page.pageNumber,
      })
    }

    for (const para of paragraphs) {
      if (para.length > effectiveMax) {
        if (buf) {
          flushBuf()
          buf = ''
        }
        chunks.push(
          ...splitLongBlock(para, page.pageNumber, chunkSize, overlap, prefix),
        )
        continue
      }

      if (!buf) {
        buf = para
      } else if (buf.length + para.length + 2 <= effectiveMax) {
        buf += '\n\n' + para
      } else {
        flushBuf()
        // Carry a short sentence-aligned overlap tail when helpful
        const tail =
          overlap > 0 && buf.length > overlap ? buf.slice(-overlap).trim() : ''
        buf =
          tail && tail.length + para.length + 2 <= effectiveMax
            ? `${tail}\n\n${para}`
            : para
      }
    }

    if (buf) flushBuf()
  }

  return chunks
}

/**
 * Geometry-aware PDF text extraction preserving paragraph breaks and reporting
 * live per-page progress with AbortSignal cancellation.
 */
export async function parsePDFDocument(
  file: File,
  options: ParseProgressOptions = {},
): Promise<DocumentPage[]> {
  throwIfAborted(options.signal)
  const pdfjsLib = await loadPdfjs()
  const arrayBuffer = await file.arrayBuffer()
  throwIfAborted(options.signal)

  const loadingTask = pdfjsLib.getDocument(createPdfDocumentParams(arrayBuffer))
  const pdf = await loadingTask.promise
  const pages: DocumentPage[] = []

  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      throwIfAborted(options.signal)
      options.onPageProgress?.(i, pdf.numPages)

      const page = await pdf.getPage(i)
      const content = await page.getTextContent()

      // Group items into visual horizontal lines by y coordinate
      const lines: Array<{ y: number; x: number; text: string }> = []
      const buckets: Array<{
        y: number
        items: Array<{ x: number; str: string }>
      }> = []

      for (const item of content.items as any[]) {
        if (!item || typeof item.str !== 'string' || !item.str.trim()) continue
        const x = Array.isArray(item.transform) ? item.transform[4] : 0
        const y = Array.isArray(item.transform) ? item.transform[5] : 0
        let bucket = buckets.find((b) => Math.abs(b.y - y) <= 4)
        if (!bucket) {
          bucket = { y, items: [] }
          buckets.push(bucket)
        }
        bucket.items.push({ x, str: item.str })
      }

      buckets.sort((a, b) => b.y - a.y)
      for (const b of buckets) {
        b.items.sort((a, c) => a.x - c.x)
        const lineText = normalizeExtractedText(
          b.items.map((it) => it.str).join(' '),
        )
        if (lineText) {
          lines.push({ y: b.y, x: b.items[0]?.x ?? 0, text: lineText })
        }
      }

      if (lines.length === 0) continue

      // Compute median line gap to detect genuine paragraph breaks
      const gaps: number[] = []
      for (let k = 1; k < lines.length; k++) {
        const dy = lines[k - 1]!.y - lines[k]!.y
        if (dy > 2 && dy < 80) gaps.push(dy)
      }
      gaps.sort((a, b) => a - b)
      const medianGap = gaps[Math.floor(gaps.length / 2)] ?? 14

      const minX = Math.min(...lines.map((l) => l.x))
      const paragraphs: string[] = []
      let paraBuf = ''

      for (let k = 0; k < lines.length; k++) {
        const line = lines[k]!
        const dy = k > 0 ? lines[k - 1]!.y - line.y : 0
        const isParaBreak =
          k > 0 &&
          (dy >= medianGap * 1.48 ||
            (line.x >= minX + 14 &&
              /[。！？.!?）)”"』」]$/.test(lines[k - 1]!.text)))

        if (isParaBreak && paraBuf) {
          paragraphs.push(paraBuf.trim())
          paraBuf = line.text
        } else if (!paraBuf) {
          paraBuf = line.text
        } else if (paraBuf.endsWith('-')) {
          paraBuf = paraBuf.slice(0, -1) + line.text
        } else {
          const prevChar = paraBuf[paraBuf.length - 1]!
          const nextChar = line.text[0]!
          const joiner =
            /[A-Za-z0-9]/.test(prevChar) && /[A-Za-z0-9]/.test(nextChar)
              ? ' '
              : ''
          paraBuf += joiner + line.text
        }
      }
      if (paraBuf) paragraphs.push(paraBuf.trim())

      const joined = paragraphs.join('\n\n').trim()
      if (joined.length > 0) {
        pages.push({ pageNumber: i, text: joined })
      }
    }
  } finally {
    void loadingTask.destroy().catch(() => undefined)
  }

  return pages
}

/**
 * Parse a Markdown file into heading-hierarchical sections preserving
 * parent heading breadcrumbs (`# Chapter > ## Section`).
 */
export function parseMarkdownDocument(
  rawText: string,
  chunkSize: number,
  overlap: number,
): ChunkTextResult {
  const normalized = rawText.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return {
      chunks: [],
      mode: 'markdown_heading',
      entryCount: 0,
      sourceFormat: 'markdown',
      chunkSize,
    }
  }

  const lines = normalized.split('\n')
  const headingStack: Array<{ level: number; text: string }> = []
  const sections: DocumentPage[] = []
  let buf: string[] = []
  let sectionIndex = 1

  const flushSection = () => {
    const body = buf.join('\n').trim()
    buf = []
    if (!body) return
    const breadcrumb = headingStack.map((h) => h.text).join(' > ')
    sections.push({
      pageNumber: sectionIndex++,
      heading: breadcrumb || undefined,
      text: body,
    })
  }

  let inFence = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      buf.push(line)
      continue
    }
    const headingMatch = !inFence ? line.match(/^(#{1,4})\s+(.+?)\s*#*$/) : null
    if (headingMatch) {
      flushSection()
      const level = headingMatch[1]!.length
      const title = headingMatch[2]!.trim()
      while (
        headingStack.length > 0 &&
        headingStack[headingStack.length - 1]!.level >= level
      ) {
        headingStack.pop()
      }
      headingStack.push({ level, text: title })
    } else {
      buf.push(line)
    }
  }
  flushSection()

  const chunks = chunkByParagraphs(sections, chunkSize, overlap)
  return {
    chunks,
    mode: sections.some((s) => s.heading) ? 'markdown_heading' : 'paragraph',
    entryCount: sections.length,
    sourceFormat: 'markdown',
    chunkSize,
  }
}

/**
 * Parse a plain text file or pasted reading note into paragraph-aligned chunks.
 */
export function parsePlainTextDocument(
  rawText: string,
  chunkSize: number,
  overlap: number,
  format: 'txt' | 'note' = 'txt',
): ChunkTextResult {
  const normalized = rawText.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return {
      chunks: [],
      mode: 'paragraph',
      entryCount: 0,
      sourceFormat: format,
      chunkSize,
    }
  }

  const chunks = chunkByParagraphs(
    [{ pageNumber: 1, text: normalized }],
    chunkSize,
    overlap,
  )
  return {
    chunks,
    mode: 'paragraph',
    entryCount: chunks.length,
    sourceFormat: format,
    chunkSize,
  }
}

/**
 * Parse an ePub file chapter-by-chapter via @flow/epubjs, preserving chapter
 * titles and paragraph structure with live progress and AbortSignal support.
 */
export async function parseEpubDocument(
  file: File,
  chunkSize: number,
  overlap: number,
  options: ParseProgressOptions = {},
): Promise<ChunkTextResult> {
  throwIfAborted(options.signal)
  const { fileToEpub } = await import('../file')
  const epub = await fileToEpub(file)
  await epub.ready
  throwIfAborted(options.signal)

  const spineItems: any[] = (epub.spine as any)?.spineItems ?? []
  const pages: DocumentPage[] = []
  const total = spineItems.length

  try {
    for (let i = 0; i < total; i++) {
      throwIfAborted(options.signal)
      options.onPageProgress?.(i + 1, total)

      const section = spineItems[i]
      if (!section) continue
      try {
        await section.load(epub.load.bind(epub))
        const doc: Document | undefined = section.document
        if (!doc?.body) continue

        const headingEl = doc.body.querySelector('h1, h2, h3, title')
        const heading = headingEl?.textContent?.trim() || undefined

        const blockEls = doc.body.querySelectorAll(
          'p, li, blockquote, h1, h2, h3, h4, dd, dt',
        )
        const paras: string[] = []
        if (blockEls.length > 0) {
          blockEls.forEach((el) => {
            const cleaned = normalizeExtractedText(el.textContent ?? '')
            if (cleaned.length >= 2) paras.push(cleaned)
          })
        } else {
          const fallback = normalizeExtractedText(doc.body.textContent ?? '')
          if (fallback) paras.push(fallback)
        }

        const joined = paras.join('\n\n').trim()
        if (joined.length >= 10) {
          pages.push({
            pageNumber: i + 1,
            heading,
            text: joined,
          })
        }
      } catch {
        // Skip unreadable chapter
      } finally {
        try {
          section.unload?.()
        } catch {
          // ignore
        }
      }
    }
  } finally {
    try {
      epub.destroy()
    } catch {
      // ignore
    }
  }

  const chunks = chunkByParagraphs(pages, chunkSize, overlap)
  return {
    chunks,
    mode: 'epub_chapter',
    entryCount: pages.length,
    sourceFormat: 'epub',
    chunkSize,
  }
}

interface EntryChunkingResult {
  chunks: { text: string; pageNumber: number }[]
  entryCount: number
  fallbackReason?: EntryFallbackReason
}

function tryEntryChunking(pages: DocumentPage[]): EntryChunkingResult {
  const fullText = pages.map((p) => p.text).join(' ')
  const patterns = [
    /\b(\d{1,4})\s+(?=[\u4e00-\u9fff（(A-Za-z])/g,
    /\b(\d{1,4})(?=[\u4e00-\u9fff（(])/g,
  ]

  const allEntries: { number: number; index: number }[] = []
  for (const pattern of patterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(fullText)) !== null) {
      const num = parseInt(match[1]!, 10)
      if (num > 0) allEntries.push({ number: num, index: match.index })
    }
    if (allEntries.length >= 15) break
  }

  const seen = new Set<number>()
  const entries = allEntries.filter((e) => {
    if (seen.has(e.index)) return false
    seen.add(e.index)
    return true
  })

  if (entries.length < 15) {
    return {
      chunks: [],
      entryCount: entries.length,
      fallbackReason: 'too_few_entries',
    }
  }

  let increasing = 0
  let decreasing = 0
  for (let i = 1; i < entries.length; i++) {
    if (entries[i]!.number > entries[i - 1]!.number) increasing++
    else decreasing++
  }
  if (increasing < entries.length * 0.7 && decreasing < entries.length * 0.7) {
    return {
      chunks: [],
      entryCount: entries.length,
      fallbackReason: 'not_sequential',
    }
  }

  const sorted = entries.sort((a, b) => a.index - b.index)
  const chunks: { text: string; pageNumber: number }[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!.index
    const end = sorted[i + 1]?.index ?? fullText.length
    const text = fullText.slice(start, end).trim()

    let pageNumber = 1
    let charCount = 0
    for (const page of pages) {
      charCount += page.text.length + 1
      if (start < charCount) {
        pageNumber = page.pageNumber
        break
      }
    }

    if (text.length >= 20) {
      if (text.length <= MAX_ENTRY_CHARS) {
        chunks.push({ text, pageNumber })
      } else {
        chunks.push(...splitLongBlock(text, pageNumber, MAX_ENTRY_CHARS, 120))
      }
    }
  }

  return chunks.length > 0
    ? { chunks, entryCount: entries.length }
    : { chunks: [], entryCount: entries.length, fallbackReason: 'empty' }
}

/**
 * Chunk parsed PDF pages: uses numbered dictionary entry splitting when
 * detected, otherwise smart paragraph-aware chunking with clean sentence breaks.
 */
export function chunkPDFPages(
  pages: DocumentPage[],
  chunkSize = 800,
  overlap = 120,
): ChunkTextResult {
  const entry = tryEntryChunking(pages)
  if (entry.chunks.length > 0) {
    return {
      chunks: entry.chunks,
      mode: 'dictionary_entry',
      entryCount: entry.entryCount,
      sourceFormat: 'pdf',
      chunkSize,
    }
  }

  const paraChunks = chunkByParagraphs(pages, chunkSize, overlap)
  return {
    chunks: paraChunks,
    mode: 'paragraph',
    entryCount: entry.entryCount,
    fallbackReason: entry.fallbackReason,
    sourceFormat: 'pdf',
    chunkSize,
  }
}

/**
 * Parse and chunk ANY supported document file (PDF / ePub / Markdown / TXT).
 */
export async function parseAndChunkFile(
  file: File,
  preset: ChunkPreset = 'balanced',
  options: ParseProgressOptions = {},
): Promise<ChunkTextResult> {
  const { chunkSize, overlap } = CHUNK_PRESETS[preset]
  const format = detectSourceFormat(file.name)

  if (format === 'pdf') {
    const pages = await parsePDFDocument(file, options)
    if (pages.length === 0) {
      throw new Error('No extractable text found in the PDF.')
    }
    return chunkPDFPages(pages, chunkSize, overlap)
  }

  if (format === 'epub') {
    return parseEpubDocument(file, chunkSize, overlap, options)
  }

  throwIfAborted(options.signal)
  const rawText = await file.text()
  if (format === 'markdown') {
    return parseMarkdownDocument(rawText, chunkSize, overlap)
  }
  return parsePlainTextDocument(rawText, chunkSize, overlap, 'txt')
}
