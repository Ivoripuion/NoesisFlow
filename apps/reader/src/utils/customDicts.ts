import { v4 as uuidv4 } from 'uuid'

import { CustomDictRecord, db } from '../db'

import {
  invalidateCustomDictCache,
  normalizeDictKey,
  RawDictEntry,
} from './presetDicts'

const MAX_CUSTOM_ENTRIES = 60_000
const MAX_ENTRY_BODY_CHARS = 12_000

const utf8Decoder =
  typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null

export interface ParsedCustomDictionary {
  title: string
  shortTitle: string
  author?: string
  format: 'stardict' | 'json' | 'csv'
  entries: RawDictEntry[]
}

function deriveShortTitle(title: string): string {
  const clean = title.trim()
  if (clean.length <= 8) return clean || '词典'
  return clean.slice(0, 7) + '…'
}

function deriveLetter(zh: string, en: string[]): string {
  const candidate = (en[0] || zh || '').trim()
  const match = candidate.match(/[A-Za-z]/)
  return match ? match[0]!.toUpperCase() : '#'
}

function stripMarkup(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|dtrn|def|ex)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function makeSummary(body: string): string {
  const oneLine = body.replace(/\s+/g, ' ').trim()
  return oneLine.length > 140 ? `${oneLine.slice(0, 140)}…` : oneLine
}

function toStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((x) => (typeof x === 'string' ? x.trim() : ''))
      .filter(Boolean)
  }
  if (typeof val === 'string' && val.trim()) {
    return val
      .split(/[;|/]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return []
}

function buildEntry(
  idx: number,
  headword: string,
  bodyRaw: string,
  extras?: {
    en?: string[]
    fr?: string[]
    de?: string[]
    other?: string[]
    aliases?: string[]
    enBody?: string
    page?: number
    seeAlso?: string[]
  },
): RawDictEntry {
  const zh = headword.trim()
  const body =
    bodyRaw.length > MAX_ENTRY_BODY_CHARS
      ? `${bodyRaw.slice(0, MAX_ENTRY_BODY_CHARS).trim()}…`
      : bodyRaw.trim()
  const en = extras?.en ?? []
  const slug = normalizeDictKey(zh).replace(/\s+/g, '-').slice(0, 40)
  return {
    id: slug ? `${slug}-${idx}` : `entry-${idx}`,
    letter: deriveLetter(zh, en),
    zh,
    aliases: extras?.aliases ?? [],
    en,
    fr: extras?.fr ?? [],
    de: extras?.de ?? [],
    other: extras?.other ?? [],
    page: extras?.page ?? 0,
    summary: makeSummary(body || extras?.enBody || ''),
    body,
    enBody: extras?.enBody,
    seeAlso: extras?.seeAlso ?? [],
  }
}

async function gunzipIfNeeded(
  buffer: ArrayBuffer,
  filename: string,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(buffer)
  const looksGzip =
    bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
  if (!looksGzip && !/\.(?:dz|gz)$/i.test(filename)) {
    return bytes
  }
  const DecompCtor = (
    globalThis as unknown as {
      DecompressionStream?: new (format: string) => unknown
    }
  ).DecompressionStream
  if (typeof DecompCtor !== 'function') {
    throw new Error(
      `Browser does not support DecompressionStream to decompress ${filename}. Please extract .dz/.gz first.`,
    )
  }
  const rawStream = new Blob([bytes]).stream() as unknown as {
    pipeThrough: (transform: unknown) => ReadableStream<Uint8Array>
  }
  const stream = rawStream.pipeThrough(new DecompCtor('gzip'))
  const decompressed = await new Response(stream).arrayBuffer()
  return new Uint8Array(decompressed)
}

function decodeStarDictRecord(slice: Uint8Array, sameTypeSeq: string): string {
  if (!utf8Decoder || slice.byteLength === 0) return ''
  const parts: string[] = []
  let hasMarkup = false

  if (sameTypeSeq) {
    let pos = 0
    for (let i = 0; i < sameTypeSeq.length && pos < slice.byteLength; i++) {
      const code = sameTypeSeq[i]!
      const isLast = i === sameTypeSeq.length - 1
      if (code === 'h' || code === 'x' || code === 'g') hasMarkup = true

      if (code >= 'A' && code <= 'Z') {
        // Binary payload with optional 4-byte length prefix
        if (isLast) break
        if (pos + 4 > slice.byteLength) break
        const dv = new DataView(slice.buffer, slice.byteOffset + pos, 4)
        const len = dv.getUint32(0, false)
        pos += 4 + len
      } else {
        let end = slice.byteLength
        if (!isLast) {
          const nul = slice.indexOf(0, pos)
          end = nul === -1 ? slice.byteLength : nul
        }
        const text = utf8Decoder.decode(slice.subarray(pos, end)).trim()
        if (text) parts.push(text)
        pos = end + 1
      }
    }
  } else {
    let pos = 0
    while (pos < slice.byteLength) {
      const code = String.fromCharCode(slice[pos]!)
      pos += 1
      if (code >= 'A' && code <= 'Z') {
        if (pos + 4 > slice.byteLength) break
        const dv = new DataView(slice.buffer, slice.byteOffset + pos, 4)
        const len = dv.getUint32(0, false)
        pos += 4 + len
      } else {
        if (code === 'h' || code === 'x' || code === 'g') hasMarkup = true
        const nul = slice.indexOf(0, pos)
        const end = nul === -1 ? slice.byteLength : nul
        const text = utf8Decoder.decode(slice.subarray(pos, end)).trim()
        if (text) parts.push(text)
        pos = nul === -1 ? slice.byteLength : nul + 1
      }
    }
  }

  const joined = parts.join('\n').trim()
  return hasMarkup ? stripMarkup(joined) : joined.replace(/\r\n/g, '\n')
}

/**
 * Pure-TS StarDict parser supporting `.ifo` + `.idx`(+`.gz`) + `.dict`(+`.dz`).
 * Decompresses RFC 1952 `.dict.dz` natively via Web `DecompressionStream('gzip')`.
 */
export async function parseStarDictFiles(
  files: File[],
): Promise<ParsedCustomDictionary> {
  if (!utf8Decoder) {
    throw new Error('TextDecoder is unavailable in this environment')
  }
  const ifoFile = files.find((f) => /\.ifo$/i.test(f.name))
  const idxFile = files.find((f) => /\.idx(?:\.gz)?$/i.test(f.name))
  const dictFile = files.find((f) => /\.dict(?:\.dz)?$/i.test(f.name))

  if (!ifoFile || !idxFile || !dictFile) {
    throw new Error(
      'StarDict import requires selecting .ifo, .idx, and .dict (or .dict.dz) files together.',
    )
  }

  const ifoText = await ifoFile.text()
  const meta: Record<string, string> = {}
  for (const line of ifoText.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq > 0) {
      meta[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim()
    }
  }

  const offsetBits = Number(meta.idxoffsetbits || '32') === 64 ? 64 : 32
  const sameTypeSeq = meta.sametypesequence || ''
  const title =
    meta.bookname || ifoFile.name.replace(/\.ifo$/i, '').trim() || 'StarDict'
  const author = meta.author || undefined

  const [idxBytes, dictBytes] = await Promise.all([
    gunzipIfNeeded(await idxFile.arrayBuffer(), idxFile.name),
    gunzipIfNeeded(await dictFile.arrayBuffer(), dictFile.name),
  ])

  const idxView = new DataView(
    idxBytes.buffer,
    idxBytes.byteOffset,
    idxBytes.byteLength,
  )
  const entries: RawDictEntry[] = []
  let pos = 0
  let count = 0

  while (pos < idxBytes.byteLength && count < MAX_CUSTOM_ENTRIES) {
    const nul = idxBytes.indexOf(0, pos)
    if (nul === -1) break
    const word = utf8Decoder.decode(idxBytes.subarray(pos, nul)).trim()
    pos = nul + 1

    let dataOffset = 0
    if (offsetBits === 64) {
      if (pos + 12 > idxBytes.byteLength) break
      const hi = idxView.getUint32(pos, false)
      const lo = idxView.getUint32(pos + 4, false)
      dataOffset = hi * 4294967296 + lo
      pos += 8
    } else {
      if (pos + 8 > idxBytes.byteLength) break
      dataOffset = idxView.getUint32(pos, false)
      pos += 4
    }

    const dataSize = idxView.getUint32(pos, false)
    pos += 4

    if (
      !word ||
      dataOffset < 0 ||
      dataOffset + dataSize > dictBytes.byteLength
    ) {
      continue
    }
    const rawDef = decodeStarDictRecord(
      dictBytes.subarray(dataOffset, dataOffset + dataSize),
      sameTypeSeq,
    )
    if (!rawDef) continue

    entries.push(buildEntry(count, word, rawDef))
    count++
  }

  if (entries.length === 0) {
    throw new Error('No valid StarDict entries could be parsed.')
  }

  return {
    title,
    shortTitle: deriveShortTitle(title),
    author,
    format: 'stardict',
    entries,
  }
}

/**
 * Parses flexible JSON dictionaries:
 *  - `{ title?, author?, entries: [{ zh/term/word, body/definition/meaning, ... }] }`
 *  - `[{ zh/term/word, body/definition/meaning, ... }]`
 *  - `{ "Term A": "Definition A", "Term B": "Definition B" }`
 */
export function parseJsonDictionary(
  rawText: string,
  fallbackTitle: string,
): ParsedCustomDictionary {
  const parsed = JSON.parse(rawText) as unknown
  let title = fallbackTitle
  let shortTitle = ''
  let author: string | undefined
  let items: unknown[] = []

  if (Array.isArray(parsed)) {
    items = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (typeof obj.title === 'string' && obj.title.trim()) {
      title = obj.title.trim()
    }
    if (typeof obj.shortTitle === 'string' && obj.shortTitle.trim()) {
      shortTitle = obj.shortTitle.trim()
    }
    if (typeof obj.author === 'string' && obj.author.trim()) {
      author = obj.author.trim()
    }
    if (Array.isArray(obj.entries)) {
      items = obj.entries
    } else if (Array.isArray(obj.items)) {
      items = obj.items
    } else {
      // Plain key-value glossary map: { "term": "definition" }
      const entries: RawDictEntry[] = []
      let idx = 0
      for (const [k, v] of Object.entries(obj)) {
        if (idx >= MAX_CUSTOM_ENTRIES) break
        if (typeof v === 'string' && k.trim() && v.trim()) {
          entries.push(buildEntry(idx++, k, v))
        }
      }
      if (entries.length > 0) {
        return {
          title,
          shortTitle: shortTitle || deriveShortTitle(title),
          author,
          format: 'json',
          entries,
        }
      }
    }
  }

  const entries: RawDictEntry[] = []
  for (
    let i = 0;
    i < items.length && entries.length < MAX_CUSTOM_ENTRIES;
    i++
  ) {
    const item = items[i]
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const headword = String(
      rec.zh ?? rec.term ?? rec.word ?? rec.headword ?? rec.key ?? '',
    ).trim()
    const body = String(
      rec.body ??
        rec.definition ??
        rec.meaning ??
        rec.translation ??
        rec.text ??
        rec.value ??
        '',
    ).trim()
    if (!headword || !body) continue

    entries.push(
      buildEntry(entries.length, headword, body, {
        en: toStringArray(rec.en ?? rec.english),
        fr: toStringArray(rec.fr ?? rec.french),
        de: toStringArray(rec.de ?? rec.german),
        other: toStringArray(rec.other),
        aliases: toStringArray(rec.aliases ?? rec.alias ?? rec.synonyms),
        enBody:
          typeof rec.enBody === 'string' && rec.enBody.trim()
            ? rec.enBody.trim()
            : undefined,
        page: typeof rec.page === 'number' ? rec.page : 0,
        seeAlso: toStringArray(rec.seeAlso),
      }),
    )
  }

  if (entries.length === 0) {
    throw new Error('No valid dictionary entries found in JSON file.')
  }

  return {
    title,
    shortTitle: shortTitle || deriveShortTitle(title),
    author,
    format: 'json',
    entries,
  }
}

function parseCsvRows(text: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  const input = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(field.trim())
      field = ''
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++
      row.push(field.trim())
      if (row.some((c) => c.length > 0)) rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field.trim())
      if (row.some((c) => c.length > 0)) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  row.push(field.trim())
  if (row.some((c) => c.length > 0)) rows.push(row)
  return rows
}

/**
 * Parses CSV or TSV glossary files (`term,definition` or `term\tdefinition`,
 * optional header row with `term`/`definition`/`en`/`fr`/`de`/`aliases`).
 */
export function parseDelimitedDictionary(
  rawText: string,
  fallbackTitle: string,
  forceTab = false,
): ParsedCustomDictionary {
  const firstLine =
    rawText
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .find((l) => l.trim().length > 0) ?? ''
  const delimiter: ',' | '\t' =
    forceTab || firstLine.includes('\t') ? '\t' : ','

  const rows = parseCsvRows(rawText, delimiter)
  if (rows.length === 0) {
    throw new Error('CSV/TSV file is empty.')
  }

  let startIdx = 0
  let colTerm = 0
  let colDef = 1
  let colEn = -1
  let colFr = -1
  let colDe = -1
  let colAliases = -1

  const header = rows[0]!.map((c) => c.toLowerCase().trim())
  const looksHeader =
    header.length >= 2 &&
    /^(term|word|headword|zh|entry|key|术语|词条|中文)$/.test(header[0]!) &&
    /^(definition|meaning|body|translation|desc|description|value|释义|定义|译文)$/.test(
      header[1]!,
    )

  if (looksHeader) {
    startIdx = 1
    colTerm = 0
    colDef = 1
    colEn = header.findIndex((h) => /^(en|english|英文)$/.test(h))
    colFr = header.findIndex((h) => /^(fr|french|法文)$/.test(h))
    colDe = header.findIndex((h) => /^(de|german|德文)$/.test(h))
    colAliases = header.findIndex((h) =>
      /^(alias|aliases|synonym|synonyms|别名)$/.test(h),
    )
  }

  const entries: RawDictEntry[] = []
  for (
    let i = startIdx;
    i < rows.length && entries.length < MAX_CUSTOM_ENTRIES;
    i++
  ) {
    const r = rows[i]!
    const term = (r[colTerm] ?? '').trim()
    const def = (r[colDef] ?? '').trim()
    if (!term || !def) continue
    entries.push(
      buildEntry(entries.length, term, def, {
        en: colEn >= 0 ? toStringArray(r[colEn]) : [],
        fr: colFr >= 0 ? toStringArray(r[colFr]) : [],
        de: colDe >= 0 ? toStringArray(r[colDe]) : [],
        aliases: colAliases >= 0 ? toStringArray(r[colAliases]) : [],
      }),
    )
  }

  if (entries.length === 0) {
    throw new Error(
      'No valid rows found. Expected at least 2 columns: term and definition.',
    )
  }

  return {
    title: fallbackTitle,
    shortTitle: deriveShortTitle(fallbackTitle),
    format: 'csv',
    entries,
  }
}

/**
 * Parses one or more user-selected dictionary files (StarDict `.ifo+.idx+.dict(.dz)`,
 * `.json`, `.csv`, or `.tsv`), saves the result into IndexedDB `db.customDicts`,
 * and invalidates the live dictionary cache so WASM SIMD search picks it up immediately.
 */
export async function importCustomDictionaryFiles(
  fileList: FileList | File[],
): Promise<CustomDictRecord> {
  if (!db) {
    throw new Error('IndexedDB is unavailable in this environment')
  }
  const files = Array.from(fileList)
  if (files.length === 0) {
    throw new Error('No files selected')
  }

  let parsed: ParsedCustomDictionary
  const hasStarDictPart = files.some((f) =>
    /\.(?:ifo|idx(?:\.gz)?|dict(?:\.dz)?)$/i.test(f.name),
  )

  if (hasStarDictPart) {
    parsed = await parseStarDictFiles(files)
  } else {
    const file = files[0]!
    const baseName = file.name.replace(/\.[^.]+$/, '').trim() || 'Custom Dict'
    const text = await file.text()
    if (/\.json$/i.test(file.name)) {
      parsed = parseJsonDictionary(text, baseName)
    } else if (/\.tsv$/i.test(file.name)) {
      parsed = parseDelimitedDictionary(text, baseName, true)
    } else if (/\.csv$/i.test(file.name)) {
      parsed = parseDelimitedDictionary(text, baseName, false)
    } else {
      // Auto-detect JSON vs delimited text
      if (
        text.trimStart().startsWith('{') ||
        text.trimStart().startsWith('[')
      ) {
        parsed = parseJsonDictionary(text, baseName)
      } else {
        parsed = parseDelimitedDictionary(text, baseName, false)
      }
    }
  }

  const record: CustomDictRecord = {
    id: `custom-${uuidv4().slice(0, 8)}`,
    title: parsed.title,
    shortTitle: parsed.shortTitle,
    author: parsed.author,
    format: parsed.format,
    entryCount: parsed.entries.length,
    createdAt: Date.now(),
    entriesJson: JSON.stringify(parsed.entries),
  }

  await db.customDicts.put(record)
  invalidateCustomDictCache()
  return record
}

export async function deleteCustomDictionary(id: string): Promise<void> {
  if (!db) return
  await db.customDicts.delete(id)
  invalidateCustomDictCache()
}
