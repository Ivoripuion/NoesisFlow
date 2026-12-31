import type { BookTab, DocumentTab, PdfTab } from '../models'
import { fastFnv1aHashHex } from '../utils/flowWasm'
import { normalizeCjkSpacing } from '../utils/textNormalize'

import type { BookSectionText } from './types'

const STRIP_SELECTOR =
  'script, style, noscript, head, template, svg, canvas, video, audio, iframe, object, embed'

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BR',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TD',
  'TH',
  'TR',
  'UL',
])

export function extractSectionText(doc?: Document): string {
  if (!doc?.body) return ''

  const clone = doc.cloneNode(true) as Document
  clone.querySelectorAll(STRIP_SELECTOR).forEach((node) => node.remove())

  const parts: string[] = []
  const walk = (node: Node) => {
    // Text node
    if (node.nodeType === 3) {
      parts.push(node.nodeValue ?? '')
      return
    }
    // Element node
    if (node.nodeType !== 1) return

    const element = node as Element
    const block = BLOCK_TAGS.has(element.tagName)
    if (block) parts.push('\n')
    element.childNodes.forEach(walk)
    if (block) parts.push('\n')
  }

  walk(clone.body)

  return normalizeCjkSpacing(
    parts
      .join('')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n'),
  ).trim()
}

interface SectionCacheEntry {
  count: number
  navPresent: boolean
  sections: BookSectionText[]
}

const cache = new WeakMap<BookTab, SectionCacheEntry>()

/**
 * Extract every spine section once per tab. `tab.sections` is stored in a
 * Valtio `ref`, so callers must not rely on reactivity for its availability.
 */
export function getBookSections(
  tab: BookTab,
  fallbackLabel?: (zeroBasedIndex: number) => string,
): BookSectionText[] | null {
  const live = tab.sections
  if (!live || live.length === 0) return null

  const navPresent = Boolean(tab.nav)
  const cached = cache.get(tab)
  if (
    cached &&
    cached.count === live.length &&
    cached.navPresent === navPresent
  ) {
    return cached.sections
  }

  const sections: BookSectionText[] = live.map((section, i) => {
    const navitem = section.navitem ?? tab.mapSectionToNavItem(section.href)
    const label =
      navitem?.label?.trim() || fallbackLabel?.(i) || `Section ${i + 1}`
    // When only navigation labels arrive later, reuse the extracted text.
    const cachedSection =
      cached && cached.count === live.length ? cached.sections[i] : undefined
    const text = cachedSection?.text ?? extractSectionText(section.document)
    return {
      index: typeof section.index === 'number' ? section.index : i,
      href: section.href,
      label,
      text,
      lower: cachedSection?.lower ?? text.toLowerCase(),
    }
  })

  cache.set(tab, { count: live.length, navPresent, sections })
  return sections
}

/**
 * Resolve a document tab's text model. EPUB is extracted synchronously from
 * loaded spine documents; PDF pages are extracted lazily (and cached).
 *
 * Returns `null` when there is no document or no extractable text (e.g. a
 * scanned PDF), so callers can surface a "no text" message instead of hanging.
 */
export async function getDocumentSections(
  tab: DocumentTab,
  fallbackLabel?: (zeroBasedIndex: number) => string,
  signal?: AbortSignal,
): Promise<BookSectionText[] | null> {
  if (tab.isPdf) {
    return (tab as PdfTab).getTextSections(fallbackLabel, signal)
  }
  return getBookSections(tab as BookTab, fallbackLabel)
}

/**
 * Text of what the user is currently looking at. `null` means no document;
 * `''` means the page has no extractable text.
 */
export async function getCurrentPageText(
  tab: DocumentTab,
): Promise<string | null> {
  if (tab.isPdf) {
    const pdf = tab as PdfTab
    if (!pdf.pdf) return null
    return pdf.getPageText(pdf.currentPage)
  }
  const contents = (tab as BookTab).rendition?.getContents()
  if (!contents?.length) return null
  return contents[0]!.document.body.textContent?.trim() ?? ''
}

export function getBookFingerprint(sections: BookSectionText[]): {
  sectionCount: number
  totalChars: number
  fingerprint: string
} {
  let totalChars = 0
  const sampleParts: string[] = []
  for (let i = 0; i < sections.length; i++) {
    const text = sections[i]!.text
    totalChars += text.length
    // Sample head + tail + length per section for fast WASM binary FNV-1a digest
    sampleParts.push(`${text.length}:${text.slice(0, 128)}:${text.slice(-64)}`)
  }
  const hash = fastFnv1aHashHex(sampleParts.join('|'))
  return {
    sectionCount: sections.length,
    totalChars,
    fingerprint: `v2:${sections.length}:${totalChars}:${hash}`,
  }
}
