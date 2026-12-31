const LATIN_STOPWORDS = new Set([
  'a',
  'about',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'book',
  'by',
  'can',
  'chapter',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'how',
  'in',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'should',
  'that',
  'the',
  'this',
  'to',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'with',
  'would',
])

const CJK_STOPWORDS = new Set([
  '的',
  '了',
  '是',
  '在',
  '和',
  '与',
  '也',
  '就',
  '都',
  '而',
  '及',
  '或',
  '我',
  '你',
  '他',
  '她',
  '它',
  '这',
  '那',
  '什么',
  '怎么',
  '如何',
  '哪些',
  '哪个',
  '请问',
  '一下',
])

const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g
const CJK_CHAR_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/
const LATIN_RE = /[a-z][a-z0-9'_-]*/g

interface WordSegment {
  segment: string
  isWordLike?: boolean
}

interface WordSegmenter {
  segment(input: string): Iterable<WordSegment>
}

const SegmenterCtor = (
  Intl as unknown as {
    Segmenter?: new (
      locale?: string,
      options?: { granularity: 'word' },
    ) => WordSegmenter
  }
).Segmenter

const segmenters = new Map<string, WordSegmenter>()

function getSegmenter(locale: string): WordSegmenter | null {
  if (!SegmenterCtor) return null
  let segmenter = segmenters.get(locale)
  if (!segmenter) {
    segmenter = new SegmenterCtor(locale, { granularity: 'word' })
    segmenters.set(locale, segmenter)
  }
  return segmenter
}

/**
 * Segment a CJK run into words with Intl.Segmenter when available.
 * Falls back to sliding bigrams (the previous behavior) otherwise, or when
 * the segmenter only produces single characters.
 */
function segmentCjkRun(run: string): string[] {
  const locale = /[\u3040-\u30ff]/.test(run) ? 'ja' : 'zh'
  const segmenter = getSegmenter(locale)
  if (segmenter) {
    try {
      const words: string[] = []
      for (const part of segmenter.segment(run)) {
        if (part.isWordLike === false) continue
        const word = part.segment.trim()
        if (word) words.push(word)
      }
      if (words.some((word) => word.length > 1)) return words
      if (run.length <= 2 && words.length > 0) return words
    } catch {
      // Fall through to bigrams.
    }
  }

  if (run.length <= 2) return [run]
  const bigrams: string[] = []
  for (let i = 0; i < run.length - 1; i++) {
    bigrams.push(run.slice(i, i + 2))
  }
  return bigrams
}

export interface QueryTerms {
  latin: string[]
  cjk: string[]
  all: string[]
}

/**
 * Very small English stemmer: enough to match drive / driver / driving,
 * define / defined, etc. without pulling in a dependency.
 */
function stemLatin(word: string): string {
  if (word.length <= 4) return word
  let stem = word.replace(/(ingly|edly|ing|ed|ly|er|est|es|s)$/, '')
  stem = stem.replace(/e$/, '')
  return stem.length >= 4 ? stem : word
}

export function tokenizeQuery(query: string): QueryTerms {
  const lower = query.toLowerCase()

  const latin: string[] = []
  const addLatin = (word: string) => {
    if (!latin.includes(word)) latin.push(word)
  }

  for (const word of lower.match(LATIN_RE) ?? []) {
    if (word.length < 2 || LATIN_STOPWORDS.has(word)) continue
    addLatin(word)
    const stem = stemLatin(word)
    if (stem !== word) addLatin(stem)
  }
  latin.splice(16)

  const cjk: string[] = []
  const addCjk = (term: string) => {
    if (!CJK_STOPWORDS.has(term) && !cjk.includes(term)) cjk.push(term)
  }

  for (const run of lower.match(CJK_RE) ?? []) {
    for (const word of segmentCjkRun(run)) {
      addCjk(word)
    }
  }

  return {
    latin,
    cjk: cjk.slice(0, 24),
    all: [...latin, ...cjk.slice(0, 24)],
  }
}

const MAX_DOC_TERMS = 200

/**
 * Extract all indexable terms from a document chunk. Unlike `tokenizeQuery`,
 * this has no per-category small caps and is used to build inverted indexes.
 */
export function tokenizeDocument(text: string): string[] {
  const lower = text.toLowerCase()
  const terms = new Set<string>()

  for (const word of lower.match(LATIN_RE) ?? []) {
    if (word.length < 2 || LATIN_STOPWORDS.has(word)) continue
    terms.add(word)
    const stem = stemLatin(word)
    if (stem !== word) terms.add(stem)
    if (terms.size >= MAX_DOC_TERMS) return Array.from(terms)
  }

  for (const run of lower.match(CJK_RE) ?? []) {
    for (const word of segmentCjkRun(run)) {
      if (word.length < 2 || CJK_STOPWORDS.has(word)) continue
      terms.add(word)
      if (terms.size >= MAX_DOC_TERMS) return Array.from(terms)
    }
  }

  return Array.from(terms)
}

export function countOccurrences(haystack: string, term: string): number {
  if (!term) return 0
  let count = 0
  let position = haystack.indexOf(term)
  while (position !== -1) {
    count++
    position = haystack.indexOf(term, position + term.length)
  }
  return count
}

export function termWeight(term: string): number {
  if (CJK_CHAR_RE.test(term)) {
    return term.length === 1 ? 0.6 : 1
  }
  return term.length >= 5 ? 1.5 : 1
}
