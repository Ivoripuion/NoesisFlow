import type { ChatProviderConfig } from '../aiConfig'

import { translateText } from './translate'

export interface Paragraph {
  element: HTMLElement
  text: string
  translatedText?: string
}

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'figcaption',
  'dd',
  'dt',
])

const CHILD_BLOCK_SELECTOR =
  'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, table, section, article'

/**
 * Extract leaf readable paragraphs from the document, avoiding duplicate
 * translation of wrapper containers (e.g. a <div> wrapping multiple <p>s).
 */
export function extractParagraphs(doc: Document): Paragraph[] {
  const paragraphs: Paragraph[] = []
  const body = doc.body
  if (!body) return paragraphs

  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node: Node) => {
      const el = node as HTMLElement
      if (
        el.dataset.translated === 'true' ||
        el.classList.contains('ai-translation')
      ) {
        return NodeFilter.FILTER_REJECT
      }

      const tagName = el.tagName.toLowerCase()
      if (!BLOCK_TAGS.has(tagName)) {
        return NodeFilter.FILTER_SKIP
      }

      // Skip wrapper blocks that contain nested block elements so we don't
      // translate both the parent wrapper and its child paragraphs.
      if (el.querySelector(CHILD_BLOCK_SELECTOR)) {
        return NodeFilter.FILTER_SKIP
      }

      const text = el.textContent?.trim()
      if (!text || text.length < 2) {
        return NodeFilter.FILTER_SKIP
      }

      return NodeFilter.FILTER_ACCEPT
    },
  })

  let node: Node | null
  while ((node = walker.nextNode())) {
    const el = node as HTMLElement
    const text = el.textContent?.trim()
    if (text) {
      paragraphs.push({
        element: el,
        text,
      })
    }
  }

  return paragraphs
}

/**
 * Translate paragraphs and insert translations into the document.
 * Uses concurrent workers and supports cancellation via AbortSignal.
 */
export async function translatePage(
  paragraphs: Paragraph[],
  config: ChatProviderConfig,
  onProgress?: (progress: number) => void,
  context?: string,
  concurrency = 3,
  prompt?: string,
  signal?: AbortSignal,
  systemPrompt?: string,
  getParagraphContext?: (paragraphText: string) => string | undefined,
  bookTitle?: string,
): Promise<{ success: number; failed: number; aborted: boolean }> {
  let success = 0
  let failed = 0
  let completed = 0

  const queue = paragraphs.map((p) => ({ paragraph: p }))
  const workers: Promise<void>[] = []

  for (let w = 0; w < Math.min(concurrency, paragraphs.length); w++) {
    workers.push(
      (async () => {
        while (queue.length > 0) {
          if (signal?.aborted) break
          const item = queue.shift()
          if (!item) break

          const { paragraph } = item

          try {
            const paraDictContext = getParagraphContext?.(paragraph.text)
            const mergedContext =
              [paraDictContext, context].filter(Boolean).join('\n\n') ||
              undefined
            const result = await translateText(
              paragraph.text,
              config,
              mergedContext,
              prompt,
              signal,
              systemPrompt,
              bookTitle,
            )

            if (result.aborted || signal?.aborted) {
              break
            }

            if (result.error || !result.text) {
              failed++
            } else {
              paragraph.translatedText = result.text
              insertTranslation(paragraph.element, result.text)
              success++
            }
          } catch (error) {
            if (signal?.aborted) break
            failed++
            console.error('Translation error:', error)
          }

          completed++
          onProgress?.(completed / paragraphs.length)
        }
      })(),
    )
  }

  await Promise.all(workers)
  return { success, failed, aborted: Boolean(signal?.aborted) }
}

/**
 * Insert a clean bilingual translation block after the original paragraph.
 */
function insertTranslation(
  originalElement: HTMLElement,
  translatedText: string,
) {
  originalElement.dataset.translated = 'true'

  const translationContainer =
    originalElement.ownerDocument.createElement('div')
  translationContainer.className = 'ai-translation'
  translationContainer.setAttribute('data-ai-translation', 'true')

  translationContainer.style.cssText = `
    margin-top: 0.45em;
    margin-bottom: 1.05em;
    padding: 0.65em 0.95em;
    background-color: rgba(128, 128, 128, 0.08);
    border-left: 3px solid rgba(59, 130, 246, 0.55);
    border-radius: 0 8px 8px 0;
    font-style: normal;
    font-size: 0.95em;
    opacity: 0.92;
    transition: opacity 0.2s ease, background-color 0.2s ease;
  `

  translationContainer.addEventListener('mouseenter', () => {
    translationContainer.style.opacity = '1'
    translationContainer.style.backgroundColor = 'rgba(128, 128, 128, 0.12)'
  })
  translationContainer.addEventListener('mouseleave', () => {
    translationContainer.style.opacity = '0.92'
    translationContainer.style.backgroundColor = 'rgba(128, 128, 128, 0.08)'
  })

  const translationText = originalElement.ownerDocument.createElement('p')
  translationText.textContent = translatedText
  translationText.style.cssText = `
    margin: 0;
    padding: 0;
    line-height: 1.65;
    word-wrap: break-word;
    overflow-wrap: break-word;
  `

  translationContainer.appendChild(translationText)

  if (originalElement.nextSibling) {
    originalElement.parentNode?.insertBefore(
      translationContainer,
      originalElement.nextSibling,
    )
  } else {
    originalElement.parentNode?.appendChild(translationContainer)
  }
}

/**
 * Remove all translations from the page
 */
export function removeTranslations(doc: Document) {
  const translations = doc.querySelectorAll('.ai-translation')
  translations.forEach((el) => el.remove())

  const translatedElements = doc.querySelectorAll('[data-translated="true"]')
  translatedElements.forEach((el) => {
    delete (el as HTMLElement).dataset.translated
  })
}
