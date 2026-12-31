import type { PdfRect } from '../annotation'

import { normalizeCjkSpacing } from './textNormalize'

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))

/**
 * Clean raw text selected from a PDF.js TextLayer:
 * - Joins hyphenated English line breaks (`exam-\nple` -> `example`)
 * - Removes hard line breaks inside paragraphs without gluing Latin words
 * - Removes spurious spaces inserted between CJK characters by PDF spans
 * - Preserves intentional paragraph breaks (blank lines)
 */
export function cleanPdfSelectionText(raw: string): string {
  if (!raw) return ''
  let text = raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')

  // Rejoin English/Latin hyphenated line wraps: "algo-\nrithm" -> "algorithm"
  text = text.replace(/([A-Za-z])-\s*\n\s*([A-Za-z])/g, '$1$2')

  // Split into paragraphs on 2+ newlines, clean single line wraps inside each
  const paragraphs = text.split(/\n{2,}/).map((para) => {
    // Join single line breaks: no space between CJK chars, single space otherwise
    const joined = para
      .replace(
        /([\u3400-\u9fff\u3000-\u303f\uff00-\uffef])\s*\n\s*([\u3400-\u9fff\u3000-\u303f\uff00-\uffef])/g,
        '$1$2',
      )
      .replace(/\s*\n\s*/g, ' ')
    return normalizeCjkSpacing(joined)
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
  })

  return paragraphs.filter(Boolean).join('\n\n').trim()
}

/**
 * Extract the best readable text from a live PDF DOM Selection/Range.
 * `selection.toString()` respects `<br>` boundaries emitted by PDF.js TextLayer,
 * unlike `range.cloneContents().textContent` which glues lines together.
 */
export function extractSelectionText(sel: Selection, range: Range): string {
  const fromSelection = sel.toString()
  if (fromSelection && fromSelection.trim()) {
    return cleanPdfSelectionText(fromSelection)
  }
  const fromRange = range.cloneContents().textContent ?? ''
  return cleanPdfSelectionText(fromRange)
}

/**
 * Find the `.pdf-page-container[data-page]` element owning a selection Range.
 */
export function findSelectionPageElement(
  range: Range,
  container: HTMLElement,
): HTMLElement | null {
  const candidates = [
    range.startContainer,
    range.endContainer,
    range.commonAncestorContainer,
  ]
  for (const node of candidates) {
    const el =
      node.nodeType === Node.ELEMENT_NODE
        ? (node as HTMLElement)
        : node.parentElement
    const pageEl = el?.closest<HTMLElement>('.pdf-page-container[data-page]')
    if (pageEl && container.contains(pageEl)) return pageEl
  }
  return null
}

/**
 * Convert a DOM selection to rects normalized to the PDF page's displayed box.
 * Both `getClientRects()` and `getBoundingClientRect()` are CSS pixels, so the
 * result is independent of zoom scale and device pixel ratio.
 */
export function selectionToNormalizedRects(
  range: Range,
  pageEl: HTMLElement,
): PdfRect[] {
  const pr = pageEl.getBoundingClientRect()
  if (!pr.width || !pr.height) return []

  return [...range.getClientRects()]
    .filter((r) => r.width > 0 && r.height > 0)
    .filter(
      (r) =>
        r.left < pr.right &&
        r.right > pr.left &&
        r.top < pr.bottom &&
        r.bottom > pr.top,
    )
    .map((r) => {
      const x = clamp01((r.left - pr.left) / pr.width)
      const y = clamp01((r.top - pr.top) / pr.height)
      return {
        x,
        y,
        width: Math.min((r.right - r.left) / pr.width, 1 - x),
        height: Math.min((r.bottom - r.top) / pr.height, 1 - y),
      }
    })
}

function djb2(str: string): string {
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0
  }
  return (hash >>> 0).toString(36)
}

/**
 * Build a stable, page-scoped annotation locator. Used as `Annotation.cfi` so
 * that `display(locator)` can jump back to the page.
 */
export function buildPdfAnnotationLocator(
  page: number,
  rects: PdfRect[],
  text: string,
): string {
  const key =
    rects
      .map((r) =>
        [r.x, r.y, r.width, r.height].map((n) => n.toFixed(3)).join(','),
      )
      .join(';') +
    '|' +
    text.slice(0, 32)
  return `pdf:${page}:${djb2(key)}`
}

/**
 * Parse any PDF locator used by this app into a 1-based page number.
 * Supports `pdf:<n>:<hash>`, `page:<n>`, `#page=<n>` and a bare number.
 */
export function parsePdfPageTarget(target: string): number | null {
  if (!target) return null
  const patterns = [
    /^pdf:(\d+)(?::|$)/,
    /^page:(\d+)$/,
    /^#?page=(\d+)$/,
    /^(\d+)$/,
  ]
  for (const re of patterns) {
    const m = target.match(re)
    if (m) return Number(m[1])
  }
  return null
}

// --- PDF.js v6 Chromium/WebKit TextLayer Selection Stabilizer ---
//
// In Chromium/Safari, dragging across `position: absolute` PDF.js TextLayer
// spans causes a notorious bug: twitching even 1px into the empty gap between
// lines makes the browser hit-test `.textLayer` directly and violently snap
// the selection all the way to the bottom of the page.
//
// This implements Mozilla PDF.js v6 `TextLayerBuilder`'s exact mitigation:
// 1. Appends an `<div class="endOfContent">` shield covering the layer behind
//    all text spans (`z-index: 0`) during active selection (`.selecting`).
// 2. On every `selectionchange` in non-Firefox browsers, dynamically moves
//    `endOfContent` in DOM order right beside the active selection boundary
//    (`anchor` / `anchor.nextSibling`). When the pointer twitches into blank
//    whitespace, the browser hits `endOfContent` right at the current edge
//    instead of jumping to the end of the page.

const activeTextLayerMap = new Map<HTMLDivElement, HTMLDivElement>()
let selectionStabilizerAC: AbortController | null = null
let cachedIsFirefox: boolean | null = null

function resetEndOfContent(
  endDiv: HTMLDivElement,
  textLayerDiv: HTMLDivElement,
) {
  if (endDiv.parentNode !== textLayerDiv || textLayerDiv.lastChild !== endDiv) {
    textLayerDiv.append(endDiv)
  }
  endDiv.style.width = ''
  endDiv.style.height = ''
  endDiv.style.userSelect = ''
  textLayerDiv.classList.remove('selecting')
}

function enableGlobalSelectionStabilizer() {
  if (selectionStabilizerAC || typeof document === 'undefined') return
  selectionStabilizerAC = new AbortController()
  const { signal } = selectionStabilizerAC

  let isPointerDown = false
  let prevRange: Range | null = null

  const resetAll = () => {
    activeTextLayerMap.forEach((endDiv, layerDiv) => {
      resetEndOfContent(endDiv, layerDiv)
    })
    prevRange = null
  }

  document.addEventListener(
    'pointerdown',
    () => {
      isPointerDown = true
    },
    { signal },
  )
  document.addEventListener(
    'pointerup',
    () => {
      isPointerDown = false
      resetAll()
    },
    { signal },
  )
  window.addEventListener(
    'blur',
    () => {
      isPointerDown = false
      resetAll()
    },
    { signal },
  )
  document.addEventListener(
    'keyup',
    () => {
      if (!isPointerDown) {
        resetAll()
      }
    },
    { signal },
  )

  document.addEventListener(
    'selectionchange',
    () => {
      const selection = document.getSelection()
      if (!selection || selection.rangeCount === 0) {
        resetAll()
        return
      }

      const activeLayers = new Set<HTMLDivElement>()
      for (let i = 0; i < selection.rangeCount; i++) {
        const range = selection.getRangeAt(i)
        for (const textLayerDiv of activeTextLayerMap.keys()) {
          if (
            !activeLayers.has(textLayerDiv) &&
            range.intersectsNode(textLayerDiv)
          ) {
            activeLayers.add(textLayerDiv)
          }
        }
      }

      for (const [textLayerDiv, endDiv] of activeTextLayerMap) {
        if (activeLayers.has(textLayerDiv)) {
          textLayerDiv.classList.add('selecting')
        } else {
          resetEndOfContent(endDiv, textLayerDiv)
        }
      }

      if (activeLayers.size === 0) {
        prevRange = null
        return
      }

      // Firefox handles PDF.js textLayer hit-testing natively without moving endOfContent
      if (cachedIsFirefox === null) {
        cachedIsFirefox =
          typeof navigator !== 'undefined' &&
          /firefox/i.test(navigator.userAgent)
      }
      if (cachedIsFirefox) return

      const range = selection.getRangeAt(0)
      let modifyStart = false
      if (prevRange) {
        try {
          modifyStart =
            range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
            range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0
        } catch {
          modifyStart = false
        }
      }

      let anchor: Node | null = modifyStart
        ? range.startContainer
        : range.endContainer

      if (anchor && anchor.nodeType === Node.TEXT_NODE) {
        anchor = anchor.parentNode
      }

      if (!modifyStart && range.endOffset === 0 && anchor) {
        let cur: Node | null = anchor
        let guard = 0
        while (cur && guard++ < 64) {
          while (cur && !cur.previousSibling) {
            cur = cur.parentNode
            if (
              cur instanceof HTMLElement &&
              cur.classList.contains('textLayer')
            ) {
              cur = null
              break
            }
          }
          if (!cur) break
          cur = cur.previousSibling
          if (cur && cur.childNodes.length > 0) {
            anchor = cur
            break
          }
        }
      }

      let anchorEl = anchor instanceof HTMLElement ? anchor : null
      const parentTextLayer = anchorEl?.closest<HTMLDivElement>('.textLayer')
      const endDiv = parentTextLayer
        ? activeTextLayerMap.get(parentTextLayer)
        : undefined

      // Ensure anchorEl's parent is `.textLayer` (or `display: contents` `.markedContent`)
      // so `endOfContent` always uses the full `.textLayer` as its containing block.
      while (
        anchorEl &&
        parentTextLayer &&
        anchorEl.parentElement &&
        anchorEl.parentElement !== parentTextLayer &&
        !anchorEl.parentElement.classList.contains('markedContent')
      ) {
        anchorEl = anchorEl.parentElement
      }

      if (
        endDiv &&
        parentTextLayer &&
        anchorEl &&
        anchorEl !== endDiv &&
        anchorEl !== parentTextLayer &&
        anchorEl.parentElement &&
        parentTextLayer.contains(anchorEl.parentElement)
      ) {
        endDiv.style.width = parentTextLayer.style.width || '100%'
        endDiv.style.height = parentTextLayer.style.height || '100%'
        endDiv.style.userSelect = 'text'
        anchorEl.parentElement.insertBefore(
          endDiv,
          modifyStart ? anchorEl : anchorEl.nextSibling,
        )
      }

      prevRange = range.cloneRange()
    },
    { signal },
  )
}

/**
 * Append `.endOfContent` to a rendered PDF.js TextLayer and bind global
 * selection stabilization so mouse twitches never snap selection to page end.
 * Returns a cleanup callback to call on unmount or before re-rendering.
 */
export function attachPdfTextLayerSelection(
  textLayerDiv: HTMLDivElement,
): () => void {
  const existing = activeTextLayerMap.get(textLayerDiv)
  if (existing) {
    existing.remove()
    activeTextLayerMap.delete(textLayerDiv)
  }

  const endOfContent = document.createElement('div')
  endOfContent.className = 'endOfContent'
  textLayerDiv.append(endOfContent)

  activeTextLayerMap.set(textLayerDiv, endOfContent)
  enableGlobalSelectionStabilizer()

  const onMouseDown = () => {
    textLayerDiv.classList.add('selecting')
  }
  textLayerDiv.addEventListener('mousedown', onMouseDown)

  return () => {
    textLayerDiv.removeEventListener('mousedown', onMouseDown)
    textLayerDiv.classList.remove('selecting')
    if (activeTextLayerMap.get(textLayerDiv) === endOfContent) {
      activeTextLayerMap.delete(textLayerDiv)
    }
    endOfContent.remove()
    if (activeTextLayerMap.size === 0 && selectionStabilizerAC) {
      selectionStabilizerAC.abort()
      selectionStabilizerAC = null
    }
  }
}
