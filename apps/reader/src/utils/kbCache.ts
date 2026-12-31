import { tokenizeDocument } from '../bookAI/keywords'
import {
  getAllEnabledChunks,
  getEnabledKBs,
  usingSQLite,
} from '../knowledgeBase/db'

import { clearWasmMatrix, loadEmbeddingsIntoWasm } from './flowWasm'

const MAX_CACHED_CHUNKS = 10000
const MAX_INDEX_POSTINGS = 2_000_000

export interface CachedChunk {
  id: string
  kbId: string
  pageNumber: number
  text: string
  textLower: string
  /** Unit-length embedding (empty Float32Array for keyword-only KBs). */
  embedding: Float32Array
  /** True when this chunk carries a valid normalized vector embedding. */
  hasVector: boolean
}

export interface KBIndex {
  chunks: CachedChunk[]
  /** term -> chunk indexes (presence list). */
  postings: Map<string, number[]>
  /** term -> document frequency. */
  df: Map<string, number>
  /** Normalized text length per chunk for BM25 length normalization. */
  docLens: Uint32Array
  /** Average chunk length across indexed chunks. */
  avgDocLen: number
  /** True when at least one enabled chunk has a vector embedding. */
  hasVectors: boolean
  /** True when all chunks share a uniform vector dimension inside WASM linear memory. */
  wasmReady: boolean
  /** Vector dimension loaded in WASM linear memory. */
  wasmDim: number
}

/** Normalize a vector to unit length. Returns null for zero/invalid vectors. */
export function normalizeVector(
  vector: ArrayLike<number>,
): Float32Array | null {
  let sum = 0
  for (let i = 0; i < vector.length; i++) {
    const value = vector[i]!
    sum += value * value
  }
  if (!Number.isFinite(sum) || sum <= 0) return null

  const norm = Math.sqrt(sum)
  const result = new Float32Array(vector.length)
  for (let i = 0; i < vector.length; i++) {
    result[i] = vector[i]! / norm
  }
  return result
}

/** Normalize a Float32Array in place to avoid a second embedding copy. */
export function normalizeInPlace(vector: Float32Array): Float32Array | null {
  let sum = 0
  for (let i = 0; i < vector.length; i++) {
    const value = vector[i]!
    sum += value * value
  }
  if (!Number.isFinite(sum) || sum <= 0) return null

  const norm = Math.sqrt(sum)
  for (let i = 0; i < vector.length; i++) {
    vector[i] = vector[i]! / norm
  }
  return vector
}

/** Dot product for unit vectors; 0 when dimensions do not match or empty. */
export function dotProduct(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let sum = 0
  for (let i = 0; i < a.length; i++) {
    sum += a[i]! * b[i]!
  }
  return sum
}

let cachedKey: string | null = null
let cachedChunks: CachedChunk[] = []
let cachedPostings: Map<string, number[]> | null = null
let cachedDf: Map<string, number> | null = null
let cachedDocLens: Uint32Array = new Uint32Array(0)
let cachedAvgDocLen = 1
let cachedHasVectors = false
let cachedWasmReady = false
let cachedWasmDim = 0

function cacheKey(
  kbs: {
    id: string
    chunkCount: number
    meta?: { updatedAt: number; dimension?: number }
  }[],
): string {
  return (
    (usingSQLite() ? 'sqlite:' : 'idb:') +
    kbs
      .map(
        (kb) =>
          `${kb.id}:${kb.chunkCount}:${kb.meta?.updatedAt ?? 0}:${
            kb.meta?.dimension ?? 0
          }`,
      )
      .join('|')
  )
}

/**
 * Load enabled chunks once per KB state, support BOTH vector-embedded AND
 * offline keyword-only KBs cleanly, pack uniform vectors into WASM SIMD128,
 * and build the BM25 inverted index.
 */
export async function getCachedKBIndex(): Promise<KBIndex> {
  const enabledKBs = await getEnabledKBs()
  const key = cacheKey(enabledKBs)

  if (key === cachedKey) {
    return {
      chunks: cachedChunks,
      postings: cachedPostings ?? new Map(),
      df: cachedDf ?? new Map(),
      docLens: cachedDocLens,
      avgDocLen: cachedAvgDocLen,
      hasVectors: cachedHasVectors,
      wasmReady: cachedWasmReady,
      wasmDim: cachedWasmDim,
    }
  }

  const rawChunks = await getAllEnabledChunks()
  const chunks: CachedChunk[] = []
  const rawEmbeddings: Float32Array[] = []
  let primaryDim = 0
  let uniformAllVectors = true
  let hasVectors = false

  for (const chunk of rawChunks) {
    if (!chunk.text || typeof chunk.text !== 'string') continue
    const emb =
      chunk.embedding instanceof Float32Array
        ? chunk.embedding
        : new Float32Array(0)
    const vecValid = emb.length > 0

    if (vecValid) {
      hasVectors = true
      if (primaryDim === 0) primaryDim = emb.length
      else if (emb.length !== primaryDim) uniformAllVectors = false
    } else {
      uniformAllVectors = false
    }

    chunks.push({
      id: chunk.id,
      kbId: chunk.kbId,
      pageNumber: chunk.pageNumber,
      text: chunk.text,
      textLower: chunk.text.toLowerCase(),
      embedding: emb,
      hasVector: vecValid,
    })
    rawEmbeddings.push(emb)
  }

  // Pack contiguous matrix into WASM SIMD128 linear memory when ALL chunks share
  // a uniform non-empty vector dimension.
  let wasmReady = false
  let wasmDim = 0
  if (uniformAllVectors && primaryDim > 0 && chunks.length > 0) {
    const loaded = await loadEmbeddingsIntoWasm(rawEmbeddings, primaryDim)
    if (loaded) {
      wasmReady = true
      wasmDim = loaded.dim
      if (process.env.NODE_ENV === 'development') {
        console.log(
          `[KB] Loaded ${loaded.count}x${loaded.dim} matrix into WASM (${
            loaded.simd ? 'SIMD128' : 'scalar'
          })`,
        )
      }
    }
  } else {
    clearWasmMatrix()
  }

  // Normalize JS vectors for non-WASM / mixed (vector + keyword-only) KBs
  if (!wasmReady) {
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!
      if (c.hasVector) {
        if (!normalizeInPlace(c.embedding)) {
          c.embedding = new Float32Array(0)
          c.hasVector = false
        }
      }
    }
    hasVectors = chunks.some((c) => c.hasVector)
  }

  // Compute chunk lengths for BM25 length normalization
  const docLens = new Uint32Array(chunks.length)
  let totalLen = 0
  for (let i = 0; i < chunks.length; i++) {
    const len = Math.max(1, chunks[i]!.text.length)
    docLens[i] = len
    totalLen += len
  }
  const avgDocLen = chunks.length > 0 ? totalLen / chunks.length : 1

  let postings: Map<string, number[]> | null = null
  let df: Map<string, number> | null = null

  if (chunks.length <= MAX_CACHED_CHUNKS) {
    const builtPostings = new Map<string, number[]>()
    let postingCount = 0
    let tooLarge = false

    outer: for (let i = 0; i < chunks.length; i++) {
      const terms = tokenizeDocument(chunks[i]!.text)
      for (const term of terms) {
        const list = builtPostings.get(term)
        if (list) {
          list.push(i)
        } else {
          builtPostings.set(term, [i])
        }
        postingCount++
        if (postingCount > MAX_INDEX_POSTINGS) {
          tooLarge = true
          break outer
        }
      }
    }

    if (!tooLarge) {
      const builtDf = new Map<string, number>()
      for (const [term, ids] of builtPostings) {
        builtDf.set(term, ids.length)
      }
      postings = builtPostings
      df = builtDf
    }
  }

  if (chunks.length <= MAX_CACHED_CHUNKS) {
    cachedKey = key
    cachedChunks = chunks
    cachedPostings = postings
    cachedDf = df
    cachedDocLens = docLens
    cachedAvgDocLen = avgDocLen
    cachedHasVectors = hasVectors
    cachedWasmReady = wasmReady
    cachedWasmDim = wasmDim
  }

  return {
    chunks,
    postings: postings ?? new Map(),
    df: df ?? new Map(),
    docLens,
    avgDocLen,
    hasVectors,
    wasmReady,
    wasmDim,
  }
}

export function invalidateKBCache(): void {
  cachedKey = null
  cachedChunks = []
  cachedPostings = null
  cachedDf = null
  cachedDocLens = new Uint32Array(0)
  cachedAvgDocLen = 1
  cachedHasVectors = false
  cachedWasmReady = false
  cachedWasmDim = 0
  clearWasmMatrix()
}
