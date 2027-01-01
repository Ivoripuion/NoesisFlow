import { saveAs } from 'file-saver'
import { v4 as uuidv4 } from 'uuid'

import { Annotation } from '../annotation'
import { db, VocabRecord } from '../db'

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function formatDateYmd(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function sanitizeFileName(
  raw: string,
  fallback = 'noesisflow-notes',
): string {
  const withoutControl = Array.from(raw)
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join('')
  const cleaned = withoutControl
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return cleaned || fallback
}

function slugifyTag(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'book'
}

function escapeYamlString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')
}

function escapeAnkiHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\t+/g, ' ')
    .replace(/\r?\n/g, '<br>')
    .trim()
}

export interface BookExportPayload {
  bookTitle: string
  author?: string
  annotations: Annotation[]
  definitions?: string[]
}

/**
 * Generates an Obsidian-ready Markdown document with YAML frontmatter,
 * `[[wikilink]]` key terms, chapter/page sections, blockquotes, and notes.
 */
export function buildObsidianMarkdown({
  bookTitle,
  author,
  annotations,
  definitions = [],
}: BookExportPayload): string {
  const title = bookTitle.trim() || 'Untitled Book'
  const today = formatDateYmd(Date.now())
  const lines: string[] = ['---', `title: "${escapeYamlString(title)}"`]
  if (author?.trim()) {
    lines.push(`author: "${escapeYamlString(author.trim())}"`)
  }
  lines.push(
    'source: NoesisFlow',
    `exported: ${today}`,
    `highlights: ${annotations.length}`,
    'tags:',
    '  - noesisflow',
    '  - reading-notes',
    '---',
    '',
    `# ${title}`,
    '',
  )

  if (definitions.length > 0) {
    lines.push('## Key Terms', '')
    for (const term of definitions) {
      const clean = term.trim()
      if (clean) lines.push(`- [[${clean}]]`)
    }
    lines.push('')
  }

  // Group by spine index while preserving reading order
  const bySpine = new Map<number, { title: string; items: Annotation[] }>()
  for (const a of annotations) {
    const idx = a.spine?.index ?? 0
    const chapterTitle = a.spine?.title?.trim() || `Section ${idx + 1}`
    const bucket = bySpine.get(idx)
    if (bucket) {
      bucket.items.push(a)
    } else {
      bySpine.set(idx, { title: chapterTitle, items: [a] })
    }
  }

  const orderedSections = [...bySpine.entries()].sort((a, b) => a[0] - b[0])
  for (const [, section] of orderedSections) {
    lines.push(`## ${section.title}`, '')
    for (const a of section.items) {
      const quoteLines = a.text
        .trim()
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
      lines.push(...quoteLines)
      const dateStr = formatDateYmd(a.createAt || Date.now())
      const colorTag = a.color ? ` #highlight/${a.color}` : ''
      lines.push(`> — *${section.title} · ${dateStr}*${colorTag}`, '')
      if (a.notes?.trim()) {
        lines.push(a.notes.trim(), '')
      }
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}

/**
 * Generates an Anki 2.1.54+ compatible TSV deck (File -> Import directly in Anki).
 * Columns: Front (quote + context) \t Back (note / citation) \t Tags
 * Note: Intentionally omits UTF-8 BOM so Anki parses `#separator:tab` cleanly.
 */
export function buildAnkiTsv({
  bookTitle,
  author,
  annotations,
}: BookExportPayload): string {
  const title = bookTitle.trim() || 'Untitled Book'
  const bookTag = slugifyTag(title)
  const citation = author?.trim() ? `${title} — ${author.trim()}` : title

  const rows: string[] = ['#separator:tab', '#html:true', '#tags column:3']

  for (const a of annotations) {
    const chapter = a.spine?.title?.trim() || ''
    const quoteHtml = escapeAnkiHtml(a.text)
    const contextMeta = chapter ? `${title} · ${chapter}` : title
    const front = `${quoteHtml}<br><small style="opacity:0.7">${escapeAnkiHtml(
      contextMeta,
    )}</small>`

    const back = a.notes?.trim()
      ? `${escapeAnkiHtml(
          a.notes,
        )}<br><br><small style="opacity:0.7">${escapeAnkiHtml(
          citation,
        )}</small>`
      : `<i>${escapeAnkiHtml(citation)}${
          chapter ? ` (${escapeAnkiHtml(chapter)})` : ''
        }</i>`

    const tags = [
      'noesisflow',
      `book::${bookTag}`,
      a.color ? `highlight::${a.color}` : '',
    ]
      .filter(Boolean)
      .join(' ')

    rows.push(`${front}\t${back}\t${tags}`)
  }

  return rows.join('\n') + '\n'
}

export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/markdown;charset=utf-8',
): void {
  const blob = new Blob([content], { type: mime })
  saveAs(blob, filename)
}

export type NewVocabInput = Omit<VocabRecord, 'id' | 'createdAt'>

/**
 * Persists a dictionary term into the local IndexedDB Vocabulary Notebook.
 * Deduplicates by normalized `(term, dictTitle)` so re-saving updates context.
 */
export async function saveVocabItem(
  input: NewVocabInput,
): Promise<VocabRecord | null> {
  if (!db) return null
  const term = input.term.trim()
  if (!term) return null

  const termLower = term.toLowerCase()
  const existingList = await db.vocab.toArray()
  const existing = existingList.find(
    (v) =>
      v.term.trim().toLowerCase() === termLower &&
      v.dictTitle === input.dictTitle,
  )

  if (existing) {
    const updated: VocabRecord = {
      ...existing,
      ...input,
      term,
      createdAt: Date.now(),
    }
    await db.vocab.put(updated)
    return updated
  }

  const record: VocabRecord = {
    id: uuidv4(),
    ...input,
    term,
    createdAt: Date.now(),
  }
  await db.vocab.put(record)
  return record
}

export async function deleteVocabItem(id: string): Promise<void> {
  if (!db) return
  await db.vocab.delete(id)
}

export async function isVocabSaved(
  term: string,
  dictTitle: string,
): Promise<boolean> {
  if (!db || !term.trim()) return false
  const lower = term.trim().toLowerCase()
  const existingList = await db.vocab.toArray()
  return existingList.some(
    (v) => v.term.trim().toLowerCase() === lower && v.dictTitle === dictTitle,
  )
}

/**
 * Exports the user's saved Vocabulary Notebook as Obsidian Markdown with `[[term]]` links.
 */
export function buildVocabObsidianMarkdown(items: VocabRecord[]): string {
  const today = formatDateYmd(Date.now())
  const lines: string[] = [
    '---',
    'title: "NoesisFlow Vocabulary Notebook"',
    'source: NoesisFlow',
    `exported: ${today}`,
    `terms: ${items.length}`,
    'tags:',
    '  - noesisflow',
    '  - vocabulary',
    '---',
    '',
    '# Vocabulary Notebook',
    '',
  ]

  for (const item of items) {
    lines.push(`## [[${item.term}]]`, '')
    const metaParts = [item.dictTitle]
    if (item.termsLine) metaParts.push(item.termsLine)
    if (item.page) metaParts.push(`p.${item.page}`)
    lines.push(`*${metaParts.join(' · ')}*`, '')

    if (item.definition.trim()) {
      lines.push(item.definition.trim(), '')
    }
    if (item.quote?.trim()) {
      const sourceNote = item.bookTitle ? ` — *${item.bookTitle}*` : ''
      lines.push(`> ${item.quote.trim()}${sourceNote}`, '')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}

/**
 * Exports the user's saved Vocabulary Notebook as an Anki 2.1.54+ TSV flashcard deck.
 */
export function buildVocabAnkiTsv(items: VocabRecord[]): string {
  const rows: string[] = ['#separator:tab', '#html:true', '#tags column:3']

  for (const item of items) {
    const frontParts = [`<b>${escapeAnkiHtml(item.term)}</b>`]
    if (item.termsLine) {
      frontParts.push(
        `<small style="opacity:0.75">${escapeAnkiHtml(item.termsLine)}</small>`,
      )
    }
    if (item.quote?.trim()) {
      const q =
        item.quote.length > 260
          ? `${item.quote.slice(0, 260).trim()}…`
          : item.quote
      frontParts.push(`<blockquote>${escapeAnkiHtml(q)}</blockquote>`)
    }
    const front = frontParts.join('<br>')

    const defRaw =
      item.definition.length > 1400
        ? `${item.definition.slice(0, 1400).trim()}…`
        : item.definition
    const citeParts = [item.dictTitle]
    if (item.page) citeParts.push(`p.${item.page}`)
    if (item.bookTitle) citeParts.push(item.bookTitle)
    const back = `${escapeAnkiHtml(
      defRaw,
    )}<br><br><small style="opacity:0.7">${escapeAnkiHtml(
      citeParts.join(' · '),
    )}</small>`

    const tags = [
      'noesisflow',
      'vocab',
      `dict::${slugifyTag(item.dictTitle)}`,
      item.bookTitle ? `book::${slugifyTag(item.bookTitle)}` : '',
    ]
      .filter(Boolean)
      .join(' ')

    rows.push(`${front}\t${back}\t${tags}`)
  }

  return rows.join('\n') + '\n'
}
