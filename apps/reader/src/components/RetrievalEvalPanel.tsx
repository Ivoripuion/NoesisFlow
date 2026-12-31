import { Overlay } from '@literal-ui/core'
import { useEffect, useRef, useState } from 'react'
import { MdClose } from 'react-icons/md'

import { useAIConfig } from '@flow/reader/hooks'

import { getRAGEmbeddingConfig } from '../aiConfig'
import {
  BookChatNotReadyError,
  assembleBookChatPrompt,
} from '../bookAI/context'
import {
  aggregateResults,
  evaluateCase,
  parseEvalCases,
} from '../bookAI/evaluation'
import type {
  EvalCaseResult,
  EvalExpectedItem,
  EvalMetrics,
  EvalTestCase,
  KindMetrics,
} from '../bookAI/evaluation'
import type { BookChatSource } from '../bookAI/types'
import type { DocumentTab } from '../models'
import { scale } from '../platform'

import { IconButton } from './Button'

const CASES_KEY = 'flow.retrievalEval.cases'
const BASELINE_KEY = 'flow.retrievalEval.baseline'
const TEMPLATE = `[
  {
    "question": "Replace with a real question",
    "expected": [
      { "kind": "book", "label": "Chapter title" },
      { "kind": "kb", "pageNumber": 1 }
    ]
  }
]`

interface RetrievalEvalPanelProps {
  tab: DocumentTab
  sectionLabel: (index: number) => string
  lastQuestion?: string
  kbIds?: string[]
  onClose: () => void
}

interface Progress {
  index: number
  total: number
}

type RetrievalMode = 'hybrid' | 'vector' | 'keyword'

interface Baseline {
  metrics: EvalMetrics
  casesText: string
  retrievalMode?: RetrievalMode
  kbIds?: string[]
  savedAt: number
}

export const RetrievalEvalPanel: React.FC<RetrievalEvalPanelProps> = ({
  tab,
  sectionLabel,
  lastQuestion,
  kbIds,
  onClose,
}) => {
  const [config] = useAIConfig()
  const [casesText, setCasesText] = useState(() => {
    if (typeof window === 'undefined') return TEMPLATE
    try {
      return localStorage.getItem(CASES_KEY) ?? TEMPLATE
    } catch {
      return TEMPLATE
    }
  })
  const [results, setResults] = useState<EvalCaseResult[]>([])
  const [metrics, setMetrics] = useState<EvalMetrics | null>(null)
  const [baseline, setBaseline] = useState<Baseline | null>(() => {
    if (typeof window === 'undefined') return null
    try {
      const raw = localStorage.getItem(BASELINE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as Baseline
      return parsed?.metrics?.book && parsed.metrics.kb ? parsed : null
    } catch {
      return null
    }
  })
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>('hybrid')
  const [running, setRunning] = useState(false)
  const [cancelRequested, setCancelRequested] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  const cancelRef = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(CASES_KEY, casesText)
    } catch {
      // Storage can be unavailable; the editor still works in memory.
    }
  }, [casesText])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelRef.current = true
      onClose()
    }
    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [onClose])

  const run = async () => {
    if (running) return

    let cases
    try {
      cases = parseEvalCases(casesText)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid test cases')
      return
    }
    if (cases.length === 0) {
      setError('Add at least one test case.')
      return
    }

    cancelRef.current = false
    setCancelRequested(false)
    setRunning(true)
    setError('')
    setResults([])
    setMetrics(null)

    const snapshot = config
    const embeddingConfig = getRAGEmbeddingConfig(snapshot)
    const accumulated: EvalCaseResult[] = []

    for (let i = 0; i < cases.length; i++) {
      if (cancelRef.current) break
      setProgress({ index: i, total: cases.length })
      const started = Date.now()

      try {
        const assembled = await assembleBookChatPrompt({
          tab,
          question: cases[i]!.question,
          history: [],
          digest: null,
          embeddingConfig,
          ragEnabled: snapshot.enableKnowledgeBase !== false,
          contextLength: snapshot.ragContextLength ?? 1000,
          sectionLabel,
          kbIds,
          retrievalMode,
        })
        accumulated.push(
          evaluateCase(
            cases[i]!,
            assembled.sources,
            Date.now() - started,
            undefined,
            assembled.stats.kbMode,
          ),
        )
      } catch (err) {
        const message =
          err instanceof BookChatNotReadyError
            ? 'Book is not ready'
            : err instanceof Error
            ? err.message
            : 'Unknown error'
        accumulated.push(
          evaluateCase(cases[i]!, [], Date.now() - started, message),
        )
      }

      if (mounted.current) setResults([...accumulated])
    }

    if (mounted.current) {
      setMetrics(aggregateResults(accumulated, cancelRef.current))
      setProgress(null)
      setRunning(false)
    }
  }

  const buildPayload = () =>
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        retrievalMode,
        kbIds,
        cases: casesText,
        results,
        metrics,
      },
      null,
      2,
    )

  const handleCopy = async () => {
    const text = buildPayload()
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const element = document.createElement('textarea')
        element.value = text
        element.style.position = 'fixed'
        element.style.opacity = '0'
        document.body.appendChild(element)
        element.select()
        document.execCommand('copy')
        element.remove()
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Ignore clipboard denial.
    }
  }

  const handleDownload = () => {
    const blob = new Blob([buildPayload()], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'retrieval-eval.json'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }

  const handleReset = () => {
    setCasesText(TEMPLATE)
    setResults([])
    setMetrics(null)
    setError('')
    setProgress(null)
    setCancelRequested(false)
  }

  const handleAddLastQuestion = () => {
    if (!lastQuestion) return

    let cases: EvalTestCase[]
    try {
      cases = parseEvalCases(casesText)
    } catch {
      setError('Fix the current JSON before adding a case.')
      return
    }

    cases.push({ question: lastQuestion, expected: [] })
    setCasesText(JSON.stringify(cases, null, 2))
    setError('')
  }

  const handleSaveBaseline = () => {
    if (!metrics) return
    const value: Baseline = {
      metrics,
      casesText,
      retrievalMode,
      kbIds,
      savedAt: Date.now(),
    }
    setBaseline(value)
    try {
      localStorage.setItem(BASELINE_KEY, JSON.stringify(value))
    } catch {
      // Ignore storage failures.
    }
  }

  const handleClearBaseline = () => {
    setBaseline(null)
    try {
      localStorage.removeItem(BASELINE_KEY)
    } catch {
      // Ignore storage failures.
    }
  }

  return (
    <>
      <Overlay className="!z-[52] !bg-black/30" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Retrieval evaluation"
        className="bg-surface text-on-surface-variant shadow-2 fixed left-1/2 top-1/2 z-[52] flex h-[min(90vh,48rem)] w-[min(calc(100vw-1rem),64rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="border-outline-variant flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <span className="typescale-title-medium text-on-surface">
            Retrieval Eval
          </span>
          {progress && (
            <span className="typescale-body-small text-on-surface-variant">
              {progress.index + 1}/{progress.total}
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select
              value={retrievalMode}
              onChange={(event) =>
                setRetrievalMode(event.target.value as RetrievalMode)
              }
              disabled={running}
              title="Retrieval mode"
              className="bg-surface-variant typescale-label-medium rounded px-2 py-1"
            >
              <option value="hybrid">Hybrid</option>
              <option value="vector">Vector only</option>
              <option value="keyword">Keyword only</option>
            </select>
            <button
              className="bg-primary text-on-primary typescale-label-medium rounded px-2.5 py-1 disabled:opacity-50"
              disabled={running}
              onClick={() => void run()}
            >
              Run
            </button>
            {running && (
              <button
                className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1"
                onClick={() => {
                  cancelRef.current = true
                  setCancelRequested(true)
                }}
              >
                {cancelRequested ? 'Cancelling…' : 'Cancel'}
              </button>
            )}
            <button
              className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1"
              disabled={running}
              onClick={handleReset}
            >
              Reset
            </button>
            <button
              className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1 disabled:opacity-50"
              disabled={results.length === 0}
              onClick={() => void handleCopy()}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1 disabled:opacity-50"
              disabled={results.length === 0}
              onClick={handleDownload}
            >
              Download
            </button>
            <IconButton
              title="Close"
              Icon={MdClose}
              size={scale(20, 24)}
              onClick={() => {
                cancelRef.current = true
                onClose()
              }}
            />
          </div>
        </div>

        <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <button
              className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1 disabled:opacity-50"
              disabled={!lastQuestion || running}
              onClick={handleAddLastQuestion}
            >
              Add last question
            </button>
            <span className="typescale-body-small text-on-surface-variant">
              Fill in expected sources after adding.
            </span>
          </div>

          <textarea
            value={casesText}
            onChange={(event) => setCasesText(event.target.value)}
            spellCheck={false}
            className="scroll bg-surface-variant typescale-body-small h-40 w-full resize-y rounded p-2 font-mono"
          />

          {error && (
            <div className="typescale-body-small text-error mt-2">{error}</div>
          )}

          {metrics && (
            <>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <MetricCard
                  title="Book retrieval"
                  metrics={metrics.book}
                  baseline={baseline?.metrics.book}
                />
                <MetricCard
                  title="Knowledge base"
                  metrics={metrics.kb}
                  baseline={baseline?.metrics.kb}
                />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1"
                  onClick={handleSaveBaseline}
                >
                  Save baseline
                </button>
                {baseline && (
                  <button
                    className="bg-surface-variant typescale-label-medium rounded px-2.5 py-1"
                    onClick={handleClearBaseline}
                  >
                    Clear baseline
                  </button>
                )}
                {baseline && (
                  <span className="typescale-body-small text-on-surface-variant">
                    Baseline {new Date(baseline.savedAt).toLocaleString()}
                    {baseline.retrievalMode
                      ? ` · mode: ${baseline.retrievalMode}`
                      : ''}
                    {baseline.kbIds
                      ? ` · scope: ${baseline.kbIds.length}`
                      : ' · scope: all'}
                    {baseline.casesText !== casesText ? ' · cases changed' : ''}
                  </span>
                )}
              </div>
              <div className="typescale-body-small text-on-surface-variant mt-2">
                {metrics.caseCount} cases · {metrics.failedCases} failed
                {metrics.cancelled ? ' · cancelled' : ''}
              </div>
            </>
          )}

          <div className="mt-3 space-y-2">
            {results.map((result, index) => (
              <div
                key={`${index}-${result.question}`}
                className="bg-surface-variant rounded p-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="typescale-label-medium text-on-surface">
                    {index + 1}. {result.question}
                  </span>
                  <span className="typescale-body-small text-on-surface-variant ml-auto">
                    {result.durationMs}ms
                  </span>
                </div>

                <div className="typescale-body-small mt-1 space-y-0.5">
                  <div>Expected: {describeExpected(result.expected)}</div>
                  <div>
                    Book: matched {result.book.matched}/{result.book.expected},
                    returned {result.book.actual}, hit@3{' '}
                    {formatHit(result.book.hitAt3)}
                  </div>
                  <div>
                    KB: matched {result.kb.matched}/{result.kb.expected},
                    returned {result.kb.actual}, hit@3{' '}
                    {formatHit(result.kb.hitAt3)}
                  </div>
                  {result.kbMode && <div>KB mode: {result.kbMode}</div>}
                  {result.error && (
                    <div className="text-error">{result.error}</div>
                  )}
                </div>

                {result.actual.length > 0 && (
                  <div className="mt-1">
                    <div className="typescale-label-medium text-on-surface-variant">
                      Actual sources
                    </div>
                    {result.actual.map((source, sourceIndex) => (
                      <div
                        key={`${source.kind}-${sourceIndex}`}
                        className={
                          source.kind === 'chapter' || source.kind === 'digest'
                            ? 'typescale-body-small opacity-50'
                            : 'typescale-body-small'
                        }
                      >
                        [{sourceIndex + 1}] {sourceLabel(source)}
                        {source.kind === 'knowledge_base' &&
                          source.similarity !== undefined && (
                            <span className="text-on-surface-variant">
                              {' '}
                              · h {source.similarity.toFixed(2)}
                              {source.vectorSimilarity !== undefined
                                ? ` / v ${source.vectorSimilarity.toFixed(2)}`
                                : ''}
                              {source.keywordScore !== undefined
                                ? ` / k ${source.keywordScore.toFixed(2)}`
                                : ''}
                            </span>
                          )}
                        {(source.kind === 'chapter' ||
                          source.kind === 'digest') &&
                          ' (ignored in metrics)'}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

const MetricCard: React.FC<{
  title: string
  metrics: KindMetrics
  baseline?: KindMetrics
}> = ({ title, metrics, baseline }) => (
  <div className="bg-surface-variant rounded p-2">
    <div className="typescale-label-medium text-on-surface">{title}</div>
    <div className="typescale-body-small mt-1 grid grid-cols-3 gap-2">
      <MetricValue
        label="Precision"
        value={metrics.precision}
        baseline={baseline?.precision}
      />
      <MetricValue
        label="Recall"
        value={metrics.recall}
        baseline={baseline?.recall}
      />
      <MetricValue
        label="Hit@3"
        value={metrics.hitAt3}
        baseline={baseline?.hitAt3}
      />
    </div>
    <div className="typescale-body-small text-on-surface-variant mt-1">
      matched {metrics.matched}/{metrics.expected}, returned {metrics.actual}
    </div>
  </div>
)

const MetricValue: React.FC<{
  label: string
  value: number | null
  baseline?: number | null
}> = ({ label, value, baseline }) => (
  <div>
    <div className="text-on-surface-variant">{label}</div>
    <div>{formatPct(value)}</div>
    {baseline !== undefined && (
      <div className="text-on-surface-variant">
        Δ {formatDelta(value, baseline)}
      </div>
    )}
  </div>
)

function formatPct(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`
}

function formatDelta(
  current: number | null,
  previous: number | null | undefined,
): string {
  if (current === null || previous === null || previous === undefined) {
    return '—'
  }
  const delta = Math.round((current - previous) * 100)
  return `${delta >= 0 ? '+' : ''}${delta}%`
}

function formatHit(value: boolean | null): string {
  return value === null ? '—' : value ? 'yes' : 'no'
}

function describeExpected(items: EvalExpectedItem[]): string {
  if (items.length === 0) return '—'
  return items
    .map((item) =>
      item.kind === 'book'
        ? `book:${item.sectionIndex ?? item.label ?? 'any'}`
        : `kb:${item.kbName ?? ''}${
            item.pageNumber !== undefined ? ` p.${item.pageNumber}` : ''
          }`,
    )
    .join(' · ')
}

function sourceLabel(source: BookChatSource): string {
  if (source.kind === 'knowledge_base') {
    return `${source.kbName ?? source.label}${
      source.pageNumber !== undefined ? ` p.${source.pageNumber}` : ''
    }`
  }
  return `${source.kind}: ${source.label}`
}

export default RetrievalEvalPanel
