import type { BookChatSource } from './types'

export interface EvalExpectedItem {
  kind: 'book' | 'kb'
  label?: string
  sectionIndex?: number
  pageNumber?: number
  kbName?: string
}

export interface EvalTestCase {
  question: string
  expected: EvalExpectedItem[]
}

export interface KindCaseStats {
  matched: number
  expected: number
  actual: number
  hitAt3: boolean | null
}

export interface EvalCaseResult {
  question: string
  expected: EvalExpectedItem[]
  actual: BookChatSource[]
  ignored: BookChatSource[]
  book: KindCaseStats
  kb: KindCaseStats
  durationMs: number
  kbMode?: 'hybrid' | 'vector' | 'keyword' | 'skipped'
  error?: string
}

export interface KindMetrics {
  precision: number | null
  recall: number | null
  hitAt3: number | null
  matched: number
  expected: number
  actual: number
  hitCases: number
  evaluableCases: number
}

export interface EvalMetrics {
  book: KindMetrics
  kb: KindMetrics
  caseCount: number
  failedCases: number
  cancelled: boolean
}

export function parseEvalCases(text: string): EvalTestCase[] {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `Invalid JSON: ${
        error instanceof Error ? error.message : 'parse failed'
      }`,
    )
  }
  if (!Array.isArray(raw)) {
    throw new Error('The top-level JSON value must be an array.')
  }

  return raw.map((item, caseIndex) => {
    const prefix = `Case ${caseIndex + 1}`
    if (!item || typeof item !== 'object') {
      throw new Error(`${prefix}: expected an object.`)
    }
    const record = item as Record<string, unknown>
    const question = record.question
    if (typeof question !== 'string' || !question.trim()) {
      throw new Error(`${prefix}: "question" must be a non-empty string.`)
    }

    const expectedRaw = record.expected ?? []
    if (!Array.isArray(expectedRaw)) {
      throw new Error(`${prefix}: "expected" must be an array.`)
    }

    const expected = expectedRaw.map((entry, index) => {
      const where = `${prefix}, expected[${index}]`
      if (!entry || typeof entry !== 'object') {
        throw new Error(`${where}: expected an object.`)
      }
      const value = entry as Record<string, unknown>
      if (value.kind !== 'book' && value.kind !== 'kb') {
        throw new Error(`${where}: "kind" must be "book" or "kb".`)
      }
      return {
        kind: value.kind,
        label: typeof value.label === 'string' ? value.label : undefined,
        sectionIndex:
          typeof value.sectionIndex === 'number'
            ? value.sectionIndex
            : undefined,
        pageNumber:
          typeof value.pageNumber === 'number' ? value.pageNumber : undefined,
        kbName: typeof value.kbName === 'string' ? value.kbName : undefined,
      } as EvalExpectedItem
    })

    return { question: question.trim(), expected }
  })
}

function matches(expected: EvalExpectedItem, source: BookChatSource): boolean {
  if (expected.kind === 'book') {
    if (source.kind !== 'book') return false
    if (expected.sectionIndex !== undefined) {
      return source.sectionIndex === expected.sectionIndex
    }
    if (expected.label) {
      return source.label.toLowerCase().includes(expected.label.toLowerCase())
    }
    return true
  }

  if (source.kind !== 'knowledge_base') return false
  if (
    expected.pageNumber !== undefined &&
    source.pageNumber !== expected.pageNumber
  ) {
    return false
  }
  if (expected.kbName) {
    const name = (source.kbName ?? source.label).toLowerCase()
    if (!name.includes(expected.kbName.toLowerCase())) return false
  }
  return true
}

function dedupeSources(sources: BookChatSource[]): BookChatSource[] {
  const seen = new Set<string>()
  const result: BookChatSource[] = []
  for (const source of sources) {
    const key =
      source.kind === 'knowledge_base'
        ? `kb:${source.kbName ?? source.label}:${source.pageNumber ?? ''}`
        : `${source.kind}:${source.sectionIndex ?? source.label}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(source)
  }
  return result
}

function evaluateKind(
  expected: EvalExpectedItem[],
  actual: BookChatSource[],
): KindCaseStats {
  const used = new Set<number>()
  let matched = 0

  for (const item of expected) {
    const index = actual.findIndex(
      (source, sourceIndex) => !used.has(sourceIndex) && matches(item, source),
    )
    if (index >= 0) {
      used.add(index)
      matched++
    }
  }

  return {
    matched,
    expected: expected.length,
    actual: actual.length,
    hitAt3:
      expected.length > 0
        ? actual
            .slice(0, 3)
            .some((source) => expected.some((item) => matches(item, source)))
        : null,
  }
}

export function evaluateCase(
  testCase: EvalTestCase,
  sources: BookChatSource[],
  durationMs: number,
  error?: string,
  kbMode?: 'hybrid' | 'vector' | 'keyword' | 'skipped',
): EvalCaseResult {
  const bookSources = dedupeSources(
    sources.filter((source) => source.kind === 'book'),
  )
  const kbSources = dedupeSources(
    sources.filter((source) => source.kind === 'knowledge_base'),
  )
  const bookExpected = testCase.expected.filter((item) => item.kind === 'book')
  const kbExpected = testCase.expected.filter((item) => item.kind === 'kb')

  return {
    question: testCase.question,
    expected: testCase.expected,
    actual: sources,
    ignored: sources.filter(
      (source) => source.kind === 'chapter' || source.kind === 'digest',
    ),
    book: evaluateKind(bookExpected, bookSources),
    kb: evaluateKind(kbExpected, kbSources),
    durationMs,
    kbMode,
    error,
  }
}

function emptyMetrics(): KindMetrics {
  return {
    precision: null,
    recall: null,
    hitAt3: null,
    matched: 0,
    expected: 0,
    actual: 0,
    hitCases: 0,
    evaluableCases: 0,
  }
}

function addCase(metrics: KindMetrics, stats: KindCaseStats): void {
  metrics.matched += stats.matched
  metrics.expected += stats.expected
  metrics.actual += stats.actual
  if (stats.expected > 0) {
    metrics.evaluableCases++
    if (stats.hitAt3) metrics.hitCases++
  }
}

function finalize(metrics: KindMetrics): KindMetrics {
  return {
    ...metrics,
    precision: metrics.actual > 0 ? metrics.matched / metrics.actual : null,
    recall: metrics.expected > 0 ? metrics.matched / metrics.expected : null,
    hitAt3:
      metrics.evaluableCases > 0
        ? metrics.hitCases / metrics.evaluableCases
        : null,
  }
}

export function aggregateResults(
  results: EvalCaseResult[],
  cancelled = false,
): EvalMetrics {
  const book = emptyMetrics()
  const kb = emptyMetrics()
  let failedCases = 0

  for (const result of results) {
    if (result.error) {
      failedCases++
      continue
    }
    addCase(book, result.book)
    addCase(kb, result.kb)
  }

  return {
    book: finalize(book),
    kb: finalize(kb),
    caseCount: results.length,
    failedCases,
    cancelled,
  }
}
