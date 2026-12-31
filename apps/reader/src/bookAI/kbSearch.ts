import { getRAGEmbeddingConfig } from '../aiConfig'
import type { AIConfig, EmbeddingProviderConfig } from '../aiConfig'
import { getAllKBs } from '../knowledgeBase/db'
import { getEmbedding } from '../utils/embedding'
import { wasmBm25AccumulateSync, wasmHybridTopK } from '../utils/flowWasm'
import { dotProduct, getCachedKBIndex, normalizeVector } from '../utils/kbCache'
import type { CachedChunk, KBIndex } from '../utils/kbCache'
import type { RAGResult } from '../utils/rag'

import { countOccurrences, termWeight, tokenizeQuery } from './keywords'

const MIN_DF_RATIO = 0.35
const MIN_DF_ABSOLUTE = 2

// Standard Okapi BM25 parameters
const BM25_K1 = 1.2
const BM25_B = 0.75

const HYBRID_VECTOR_WEIGHT = 0.7
const HYBRID_KEYWORD_WEIGHT = 0.3
const HYBRID_MIN_COSINE = 0.3
const HYBRID_MIN_KEYWORD_NORM = 0.5

interface ScopedChunk {
  chunk: CachedChunk
  index: number
}

interface ScoredEntry extends ScopedChunk {
  keywordScore: number
  matched: number
}

function scopeChunks(data: KBIndex, kbIds?: string[]): ScopedChunk[] {
  const scope = kbIds ? new Set(kbIds) : null
  const result: ScopedChunk[] = []

  for (let i = 0; i < data.chunks.length; i++) {
    const chunk = data.chunks[i]!
    if (!scope || scope.has(chunk.kbId)) {
      result.push({ chunk, index: i })
    }
  }
  return result
}

function prepareTerms(
  allTerms: string[],
  totalChunks: number,
  dfFor: (term: string) => number,
): string[] {
  if (totalChunks < 4) return allTerms
  const maxDf = Math.max(
    MIN_DF_ABSOLUTE,
    Math.floor(totalChunks * MIN_DF_RATIO),
  )
  return allTerms.filter((term) => dfFor(term) <= maxDf)
}

function indexDf(data: KBIndex, scoped: ScopedChunk[]) {
  if (data.postings.size === 0) {
    return (term: string) => {
      let df = 0
      for (const { chunk } of scoped) {
        if (chunk.textLower.includes(term)) df++
      }
      return df
    }
  }

  const inScope = new Set(scoped.map(({ index }) => index))
  return (term: string) => {
    const ids = data.postings.get(term)
    if (!ids) return 0
    let df = 0
    for (const id of ids) {
      if (inScope.has(id)) df++
    }
    return df
  }
}

/**
 * Okapi BM25 scoring with IDF, term frequency saturation (k1=1.2),
 * document length normalization (b=0.75), and multilingual term weights.
 */
function bm25KeywordScores(
  data: KBIndex,
  scoped: ScopedChunk[],
  terms: string[],
  dfFor: (term: string) => number,
): Map<number, { score: number; matched: number }> {
  const scores = new Map<number, { score: number; matched: number }>()
  const N = Math.max(1, scoped.length)
  const avgLen = Math.max(1, data.avgDocLen)

  const bm25TermContrib = (
    chunkIndex: number,
    chunkLower: string,
    term: string,
    idf: number,
    weight: number,
  ): number => {
    const tf = Math.min(8, Math.max(1, countOccurrences(chunkLower, term)))
    const docLen = data.docLens[chunkIndex] || chunkLower.length || 1
    const normTf =
      (tf * (BM25_K1 + 1)) /
      (tf + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / avgLen)))
    return idf * normTf * weight
  }

  if (data.postings.size > 0) {
    const inScope = new Set(scoped.map(({ index }) => index))
    // Use WASM SIMD128 f32x4 batch BM25 scorer when scoring medium/large KBs
    if (scoped.length >= 64) {
      const count = scoped.length
      const indexToPos = new Map<number, number>()
      const docLensF32 = new Float32Array(count)
      const outScores = new Float32Array(count)
      const matchedCounts = new Uint16Array(count)
      const tfsF32 = new Float32Array(count)

      for (let p = 0; p < count; p++) {
        const idx = scoped[p]!.index
        indexToPos.set(idx, p)
        docLensF32[p] = data.docLens[idx] || scoped[p]!.chunk.text.length || 1
      }

      const invAvgLen = 1 / avgLen
      let usedWasm = false

      for (const term of terms) {
        const ids = data.postings.get(term)
        if (!ids) continue
        const df = dfFor(term)
        if (df === 0) continue
        const idfWeight =
          Math.log(1 + (N - df + 0.5) / (df + 0.5)) * termWeight(term)

        tfsF32.fill(0)
        let termHits = 0
        for (const id of ids) {
          const pos = indexToPos.get(id)
          if (pos === undefined) continue
          const tf = Math.min(
            8,
            Math.max(1, countOccurrences(data.chunks[id]!.textLower, term)),
          )
          tfsF32[pos] = tf
          matchedCounts[pos] = matchedCounts[pos]! + 1
          termHits++
        }
        if (termHits === 0) continue

        if (
          wasmBm25AccumulateSync(
            tfsF32,
            docLensF32,
            outScores,
            idfWeight,
            BM25_K1,
            BM25_B,
            invAvgLen,
          )
        ) {
          usedWasm = true
        } else {
          // Scalar fallback if scratch WASM hasn't initialized yet
          const numScale = idfWeight * (BM25_K1 + 1)
          const baseConst = BM25_K1 * (1 - BM25_B)
          const lenScale = BM25_K1 * BM25_B * invAvgLen
          for (let p = 0; p < count; p++) {
            const tf = tfsF32[p]!
            if (tf > 0) {
              outScores[p] =
                outScores[p]! +
                (tf * numScale) / (tf + baseConst + docLensF32[p]! * lenScale)
            }
          }
        }
      }

      for (let p = 0; p < count; p++) {
        const m = matchedCounts[p]!
        if (m > 0 && outScores[p]! > 0) {
          scores.set(scoped[p]!.index, { score: outScores[p]!, matched: m })
        }
      }
      if (usedWasm || scores.size > 0) return scores
    }

    for (const term of terms) {
      const ids = data.postings.get(term)
      if (!ids) continue
      const df = dfFor(term)
      if (df === 0) continue
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      const weight = termWeight(term)

      for (const id of ids) {
        if (!inScope.has(id)) continue
        const chunk = data.chunks[id]!
        const contrib = bm25TermContrib(id, chunk.textLower, term, idf, weight)
        const entry = scores.get(id)
        if (entry) {
          entry.score += contrib
          entry.matched++
        } else {
          scores.set(id, { score: contrib, matched: 1 })
        }
      }
    }
    return scores
  }

  // Fallback for very large KBs where inverted postings were skipped
  for (const term of terms) {
    const df = dfFor(term)
    if (df === 0) continue
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
    const weight = termWeight(term)
    for (const { chunk, index } of scoped) {
      if (!chunk.textLower.includes(term)) continue
      const contrib = bm25TermContrib(index, chunk.textLower, term, idf, weight)
      const entry = scores.get(index)
      if (entry) {
        entry.score += contrib
        entry.matched++
      } else {
        scores.set(index, { score: contrib, matched: 1 })
      }
    }
  }
  return scores
}

function collect(
  scores: Map<number, { score: number; matched: number }>,
  scoped: ScopedChunk[],
  minMatches: number,
): ScoredEntry[] {
  const result: ScoredEntry[] = []
  for (const entry of scoped) {
    const score = scores.get(entry.index)
    if (score && score.matched >= minMatches) {
      result.push({
        ...entry,
        keywordScore: score.score,
        matched: score.matched,
      })
    }
  }
  return result
}

function toResults(scored: ScoredEntry[], topK: number): RAGResult[] {
  const ranked = scored
    .filter((result) => result.keywordScore > 0)
    .sort(
      (a, b) =>
        b.keywordScore - a.keywordScore ||
        a.chunk.text.length - b.chunk.text.length,
    )
    .slice(0, topK)

  const maxScore = ranked[0]?.keywordScore ?? 0
  return ranked.map((result) => ({
    text: result.chunk.text,
    similarity: maxScore > 0 ? result.keywordScore / maxScore : 0,
    keywordScore: result.keywordScore,
    kbId: result.chunk.kbId,
    pageNumber: result.chunk.pageNumber,
    chunkId: result.chunk.id,
  }))
}

function keywordResults(
  data: KBIndex,
  scoped: ScopedChunk[],
  allTerms: string[],
  topK: number,
): RAGResult[] {
  const dfFor = indexDf(data, scoped)
  const terms = prepareTerms(allTerms, scoped.length, dfFor)
  const strictMin = terms.length >= 3 ? 2 : 1

  let scores = bm25KeywordScores(data, scoped, terms, dfFor)
  let scored = collect(scores, scoped, strictMin)

  if (scored.length === 0 && terms.length < allTerms.length) {
    const relaxed = allTerms.filter(
      (term) => terms.includes(term) || /[a-z]/.test(term),
    )
    if (relaxed.length > 0) {
      scores = bm25KeywordScores(data, scoped, relaxed, dfFor)
      scored = collect(scores, scoped, 1)
    }
  }

  return toResults(scored, topK)
}

/**
 * Pure Okapi BM25 retrieval across all enabled KBs (works completely offline
 * with zero embedding API requirement).
 */
export async function searchKBByKeywords(
  query: string,
  topK = 3,
  kbIds?: string[],
): Promise<RAGResult[]> {
  const allTerms = tokenizeQuery(query).all
  if (allTerms.length === 0) return []

  const data = await getCachedKBIndex()
  const scoped = scopeChunks(data, kbIds)
  if (scoped.length === 0) return []

  return keywordResults(data, scoped, allTerms, topK)
}

export interface HybridSearchResult {
  results: RAGResult[]
  mode: 'hybrid' | 'keyword'
}

/**
 * Hybrid retrieval: combines WASM SIMD128 cosine similarity with Okapi BM25.
 * Seamlessly handles pure vector KBs, pure offline keyword KBs, and mixed sets.
 */
export async function searchKBHybrid(
  query: string,
  config: EmbeddingProviderConfig | null,
  topK = 3,
  kbIds?: string[],
): Promise<HybridSearchResult> {
  const allTerms = tokenizeQuery(query).all
  if (allTerms.length === 0) return { results: [], mode: 'keyword' }

  const data = await getCachedKBIndex()
  const scoped = scopeChunks(data, kbIds)
  if (scoped.length === 0) return { results: [], mode: 'keyword' }

  const dfFor = indexDf(data, scoped)
  const terms = prepareTerms(allTerms, scoped.length, dfFor)
  const scores = bm25KeywordScores(data, scoped, terms, dfFor)
  const scopedHasVectors = scoped.some(({ chunk }) => chunk.hasVector)

  if (config && data.hasVectors && scopedHasVectors) {
    const embeddingResult = await getEmbedding(query, config)
    if (!embeddingResult.error && embeddingResult.embedding.length > 0) {
      const queryVector = normalizeVector(embeddingResult.embedding)
      if (queryVector) {
        // Fast path: fused SIMD128 cosine + BM25 Top-K inside WASM binary
        if (data.wasmReady && queryVector.length === data.wasmDim) {
          const scopeIndices = kbIds
            ? new Set(scoped.map(({ index }) => index))
            : null
          const wasmHits = wasmHybridTopK({
            queryVector,
            keywordScores: scores,
            scopeIndices,
            vecWeight: HYBRID_VECTOR_WEIGHT,
            kwWeight: HYBRID_KEYWORD_WEIGHT,
            minCosine: HYBRID_MIN_COSINE,
            minKeywordNorm: HYBRID_MIN_KEYWORD_NORM,
            topK,
          })

          if (wasmHits) {
            return {
              results: wasmHits.map((hit) => {
                const chunk = data.chunks[hit.index]!
                return {
                  text: chunk.text,
                  similarity: hit.score,
                  vectorSimilarity: hit.cosine,
                  keywordScore: scores.get(hit.index)?.score ?? 0,
                  kbId: chunk.kbId,
                  pageNumber: chunk.pageNumber,
                  chunkId: chunk.id,
                }
              }),
              mode: 'hybrid',
            }
          }
        }

        // Mixed JS path (handles vector KBs + offline keyword-only KBs together)
        let maxKeyword = 0
        for (const { index } of scoped) {
          const score = scores.get(index)
          if (score && score.score > maxKeyword) maxKeyword = score.score
        }

        const ranked = scoped
          .map(({ chunk, index }) => {
            const keywordScore = scores.get(index)?.score ?? 0
            const keywordNorm = maxKeyword > 0 ? keywordScore / maxKeyword : 0
            const cosine = chunk.hasVector
              ? Math.max(0, dotProduct(queryVector, chunk.embedding))
              : 0
            // Keyword-only chunks are scored fairly against vector chunks when
            // their BM25 match is strong.
            const hybrid = chunk.hasVector
              ? HYBRID_VECTOR_WEIGHT * cosine +
                HYBRID_KEYWORD_WEIGHT * keywordNorm
              : keywordNorm * 0.72
            return {
              chunk,
              index,
              keywordScore,
              cosine,
              keywordNorm,
              hybrid,
            }
          })
          .filter(
            (result) =>
              result.cosine >= HYBRID_MIN_COSINE ||
              result.keywordNorm >= HYBRID_MIN_KEYWORD_NORM,
          )
          .sort((a, b) => b.hybrid - a.hybrid)
          .slice(0, topK)

        return {
          results: ranked.map((result) => ({
            text: result.chunk.text,
            similarity: result.hybrid,
            vectorSimilarity: result.cosine,
            keywordScore: result.keywordScore,
            kbId: result.chunk.kbId,
            pageNumber: result.chunk.pageNumber,
            chunkId: result.chunk.id,
          })),
          mode: 'hybrid',
        }
      }
    }
  }

  return {
    results: keywordResults(data, scoped, allTerms, topK),
    mode: 'keyword',
  }
}

export async function searchKBWithConfig(
  query: string,
  config: AIConfig,
  topK = 3,
): Promise<RAGResult[]> {
  if (config.enableKnowledgeBase === false) return []
  const embeddingConfig = getRAGEmbeddingConfig(config)
  const hybrid = await searchKBHybrid(query, embeddingConfig, topK)
  return hybrid.results
}

export async function getKBNameMap(): Promise<Map<string, string>> {
  const kbs = await getAllKBs()
  return new Map(kbs.map((kb) => [kb.id, kb.name]))
}
