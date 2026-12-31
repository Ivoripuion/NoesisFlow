import { v4 as uuidv4 } from 'uuid'

import type { EmbeddingProviderConfig } from '../aiConfig'
import { db as readerDb } from '../db'
import {
  createKBWithChunks,
  deleteChunk as dbDeleteChunk,
  deleteKB as dbDeleteKB,
  getAllKBs,
  getChunksByKB,
  getKB,
  renameKB as dbRenameKB,
  replaceKBChunks,
  switchToSQLite as dbSwitchToSQLite,
  reconnectFolder as dbReconnectFolder,
  toggleKB as dbToggleKB,
  updateChunkText as dbUpdateChunkText,
  updateKBEmbeddings,
  updateKBTags as dbUpdateKBTags,
} from '../knowledgeBase/db'
import type {
  KBChunk,
  KBIndexMode,
  KBMeta,
  KBSourceFormat,
  KnowledgeBase,
} from '../knowledgeBase/types'

import {
  CHUNK_PRESETS,
  type ChunkPreset,
  type ChunkTextResult,
  parseAndChunkFile,
  parseMarkdownDocument,
  parsePlainTextDocument,
} from './docParser'
import { batchEmbed, getEmbedding } from './embedding'
import { wasmHybridTopK } from './flowWasm'
import {
  dotProduct,
  getCachedKBIndex,
  invalidateKBCache,
  normalizeVector,
} from './kbCache'

export interface IngestProgress {
  phase: 'parsing' | 'embedding' | 'saving'
  current: number
  total: number
  message: string
  errors?: number
}

export type IngestSource =
  | File
  | {
      text: string
      format?: 'markdown' | 'txt' | 'note'
    }

export interface IngestOptions {
  /** Existing KB to replace atomically. Its id/name/createdAt are kept. */
  replaceKbId?: string
  /** 'auto' uses hybrid when embeddingConfig is provided, else offline keyword. */
  indexMode?: 'auto' | KBIndexMode
  /** Chunk granularity preset (default: 'balanced'). */
  chunkPreset?: ChunkPreset
  /** Optional grouping tags (e.g. ['精神分析', '拉康']). */
  tags?: string[]
  signal?: AbortSignal
  onProgress?: (progress: IngestProgress) => void
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
}

/**
 * Unified ingestion pipeline:
 * Supports PDF, ePub, Markdown, TXT, and pasted notes; works out of the box
 * in IndexedDB OR SQLite, and supports BOTH zero-cost offline BM25 keyword
 * indexing and WASM-accelerated vector hybrid indexing.
 */
export async function ingestDocument(
  source: IngestSource,
  name: string,
  embeddingConfig: EmbeddingProviderConfig | null,
  options: IngestOptions = {},
): Promise<KnowledgeBase> {
  const { onProgress, signal } = options
  const preset = options.chunkPreset ?? 'balanced'
  const { chunkSize, overlap } = CHUNK_PRESETS[preset]

  throwIfAborted(signal)

  // Phase 1: Parse & structure-aware chunking
  onProgress?.({ phase: 'parsing', current: 0, total: 0, message: '' })

  let chunked: ChunkTextResult
  let sourceFormat: KBSourceFormat
  if (source instanceof File) {
    chunked = await parseAndChunkFile(source, preset, {
      signal,
      onPageProgress: (current, total) => {
        onProgress?.({ phase: 'parsing', current, total, message: '' })
      },
    })
    sourceFormat = chunked.sourceFormat ?? 'pdf'
  } else {
    const fmt = source.format ?? 'note'
    chunked =
      fmt === 'markdown'
        ? parseMarkdownDocument(source.text, chunkSize, overlap)
        : parsePlainTextDocument(source.text, chunkSize, overlap, fmt)
    sourceFormat = fmt
  }

  throwIfAborted(signal)

  const chunks = chunked.chunks
  if (chunks.length === 0) {
    throw new Error(
      'No extractable text or chunks produced from this document.',
    )
  }

  onProgress?.({
    phase: 'parsing',
    current: chunks.length,
    total: chunks.length,
    message: '',
  })

  const kbId = options.replaceKbId ?? uuidv4()
  const wantHybrid =
    options.indexMode === 'hybrid' ||
    (options.indexMode !== 'keyword' && Boolean(embeddingConfig))

  let dbChunks: KBChunk[] = []
  let dimension = 0
  let failedCount = 0
  let effectiveMode: KBIndexMode = 'keyword'
  let embeddingModel = ''

  if (wantHybrid && embeddingConfig) {
    // Phase 2: Vector embeddings with retry + AbortSignal
    const texts = chunks.map((c) => c.text)
    const embeddings = await batchEmbed(
      texts,
      embeddingConfig,
      (completed, total) => {
        onProgress?.({
          phase: 'embedding',
          current: completed,
          total,
          message: '',
        })
      },
      2,
      20,
      signal,
    )
    throwIfAborted(signal)

    const missing = embeddings
      .map((emb, index) => (emb && emb.length > 0 ? -1 : index))
      .filter((index) => index >= 0)
    if (missing.length > 0) {
      const retry = await batchEmbed(
        missing.map((index) => texts[index]!),
        embeddingConfig,
        undefined,
        1,
        10,
        signal,
      )
      throwIfAborted(signal)
      missing.forEach((index, retryIndex) => {
        const emb = retry[retryIndex]
        if (emb && emb.length > 0) {
          embeddings[index] = emb
        }
      })
    }

    dimension =
      embeddings.find((emb): emb is number[] => Boolean(emb && emb.length > 0))
        ?.length ?? 0

    for (let i = 0; i < chunks.length; i++) {
      const emb = embeddings[i]
      if (
        emb &&
        emb.length > 0 &&
        (dimension === 0 || emb.length === dimension)
      ) {
        dbChunks.push({
          id: uuidv4(),
          kbId,
          pageNumber: chunks[i]!.pageNumber,
          text: chunks[i]!.text,
          embedding: new Float32Array(emb),
        })
      } else {
        failedCount++
      }
    }

    onProgress?.({
      phase: 'embedding',
      current: chunks.length,
      total: chunks.length,
      message: '',
      errors: failedCount,
    })

    if (dbChunks.length === 0) {
      throw new Error(
        `All ${chunks.length} embeddings failed. Verify your embedding model config or switch to Offline Keyword mode.`,
      )
    }

    if (options.replaceKbId && failedCount > 0) {
      throw new Error(
        `Re-index aborted: ${failedCount}/${chunks.length} chunks could not be embedded. Existing index was kept.`,
      )
    }

    effectiveMode = 'hybrid'
    embeddingModel = embeddingConfig.embeddingModelName
  } else {
    // Zero-cost offline full-text BM25 index (empty embedding Float32Array)
    dbChunks = chunks.map((c) => ({
      id: uuidv4(),
      kbId,
      pageNumber: c.pageNumber,
      text: c.text,
      embedding: new Float32Array(0),
    }))
    effectiveMode = 'keyword'
  }

  throwIfAborted(signal)
  onProgress?.({ phase: 'saving', current: 1, total: 1, message: '' })

  const existingKb = options.replaceKbId ? await getKB(kbId) : null
  const mergedTags = options.tags ?? existingKb?.tags ?? existingKb?.meta?.tags

  const meta: KBMeta = {
    embeddingModel,
    dimension,
    chunkingMode: chunked.mode,
    entryCount: chunked.entryCount,
    fallbackReason: chunked.fallbackReason,
    failedChunks: failedCount,
    updatedAt: Date.now(),
    indexMode: effectiveMode,
    sourceFormat,
    chunkSize,
    tags: mergedTags,
  }

  if (options.replaceKbId) {
    await replaceKBChunks(kbId, dbChunks, meta)
  } else {
    await createKBWithChunks(kbId, name, dbChunks, meta)
  }

  invalidateKBCache()

  const kb = await getKB(kbId)
  if (!kb) throw new Error('Failed to persist the knowledge base')
  return kb
}

/** Backward-compatible PDF ingestion entry point. */
export async function ingestPDF(
  file: File,
  name: string,
  config: EmbeddingProviderConfig | null,
  options: IngestOptions = {},
): Promise<KnowledgeBase> {
  return ingestDocument(file, name, config, options)
}

/**
 * 1-click import a book already stored in the Flow Library (IndexedDB `files`)
 * directly into the Knowledge Base without re-selecting it from disk.
 */
export async function ingestBookFromLibrary(
  bookId: string,
  bookName: string,
  embeddingConfig: EmbeddingProviderConfig | null,
  options: IngestOptions = {},
): Promise<KnowledgeBase> {
  const fileRecord = await readerDb?.files.get(bookId)
  if (!fileRecord?.file) {
    throw new Error('Local book file not found in browser storage.')
  }
  const cleanName = bookName.replace(/\.(epub|pdf)$/i, '')
  const file =
    fileRecord.file instanceof File
      ? fileRecord.file
      : new File([fileRecord.file], bookName)
  return ingestDocument(file, cleanName, embeddingConfig, options)
}

/**
 * Upgrade an existing keyword-only KB to Vector Hybrid in-place by embedding
 * its stored chunks (no source file re-upload required).
 */
export async function upgradeKBToVector(
  kbId: string,
  embeddingConfig: EmbeddingProviderConfig,
  options: {
    signal?: AbortSignal
    onProgress?: (progress: IngestProgress) => void
  } = {},
): Promise<KnowledgeBase> {
  const { signal, onProgress } = options
  throwIfAborted(signal)

  const existingChunks = await getChunksByKB(kbId)
  if (existingChunks.length === 0) {
    throw new Error('This knowledge base has no chunks to embed.')
  }

  const texts = existingChunks.map((c) => c.text)
  const embeddings = await batchEmbed(
    texts,
    embeddingConfig,
    (completed, total) => {
      onProgress?.({
        phase: 'embedding',
        current: completed,
        total,
        message: '',
      })
    },
    2,
    20,
    signal,
  )
  throwIfAborted(signal)

  const missing = embeddings
    .map((emb, index) => (emb && emb.length > 0 ? -1 : index))
    .filter((index) => index >= 0)
  if (missing.length > 0) {
    const retry = await batchEmbed(
      missing.map((index) => texts[index]!),
      embeddingConfig,
      undefined,
      1,
      10,
      signal,
    )
    throwIfAborted(signal)
    missing.forEach((index, retryIndex) => {
      const emb = retry[retryIndex]
      if (emb && emb.length > 0) embeddings[index] = emb
    })
  }

  const dimension =
    embeddings.find((emb): emb is number[] => Boolean(emb && emb.length > 0))
      ?.length ?? 0
  if (dimension === 0) {
    throw new Error('Embedding failed for all chunks.')
  }

  const vectorMap = new Map<string, Float32Array>()
  let failed = 0
  for (let i = 0; i < existingChunks.length; i++) {
    const emb = embeddings[i]
    if (emb && emb.length === dimension) {
      vectorMap.set(existingChunks[i]!.id, new Float32Array(emb))
    } else {
      failed++
    }
  }

  onProgress?.({ phase: 'saving', current: 1, total: 1, message: '' })
  await updateKBEmbeddings(
    kbId,
    vectorMap,
    embeddingConfig.embeddingModelName,
    dimension,
    failed,
  )
  invalidateKBCache()

  const updated = await getKB(kbId)
  if (!updated) throw new Error('Knowledge base not found after upgrade.')
  return updated
}

export function cosineSimilarity(a: number[], b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!
    const vb = b[i]!
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

export interface RAGResult {
  text: string
  similarity: number
  kbId?: string
  pageNumber?: number
  chunkId?: string
  vectorSimilarity?: number
  keywordScore?: number
}

export const RAG_MIN_SIMILARITY = 0.4
export const RAG_RELATIVE_MARGIN = 0.1

const DEBUG = process.env.NODE_ENV === 'development'

export async function searchKB(
  query: string,
  config: EmbeddingProviderConfig | null,
  topK = 3,
  kbIds?: string[],
): Promise<RAGResult[]> {
  if (!config) return []

  const result = await getEmbedding(query, config)
  if (result.error || result.embedding.length === 0) {
    if (DEBUG) console.log('[RAG] Embedding failed or not configured')
    return []
  }

  const queryVector = normalizeVector(result.embedding)
  if (!queryVector) return []

  const data = await getCachedKBIndex()
  if (!data.hasVectors) return []
  const scope = kbIds ? new Set(kbIds) : null

  if (data.wasmReady && queryVector.length === data.wasmDim) {
    let scopeIndices: Set<number> | null = null
    if (scope) {
      scopeIndices = new Set<number>()
      for (let i = 0; i < data.chunks.length; i++) {
        if (scope.has(data.chunks[i]!.kbId)) scopeIndices.add(i)
      }
      if (scopeIndices.size === 0) return []
    }

    const wasmHits = wasmHybridTopK({
      queryVector,
      scopeIndices,
      vecWeight: 1,
      kwWeight: 0,
      minCosine: RAG_MIN_SIMILARITY,
      minKeywordNorm: 2,
      topK,
    })

    if (wasmHits) {
      const top = wasmHits[0]
      if (!top || top.cosine < RAG_MIN_SIMILARITY) return []
      const cutoff = Math.max(
        RAG_MIN_SIMILARITY,
        top.cosine - RAG_RELATIVE_MARGIN,
      )
      return wasmHits
        .filter((hit) => hit.cosine >= cutoff)
        .map((hit) => {
          const chunk = data.chunks[hit.index]!
          return {
            text: chunk.text,
            similarity: hit.cosine,
            kbId: chunk.kbId,
            pageNumber: chunk.pageNumber,
            chunkId: chunk.id,
          }
        })
    }
  }

  const scopedChunks = (
    scope ? data.chunks.filter((chunk) => scope.has(chunk.kbId)) : data.chunks
  ).filter((c) => c.hasVector)

  if (scopedChunks.length === 0) return []

  const scored = scopedChunks.map((chunk) => ({
    text: chunk.text,
    similarity: Math.max(0, dotProduct(queryVector, chunk.embedding)),
    kbId: chunk.kbId,
    pageNumber: chunk.pageNumber,
    chunkId: chunk.id,
  }))

  const sorted = scored.sort((a, b) => b.similarity - a.similarity)
  const top = sorted[0]
  if (!top || top.similarity < RAG_MIN_SIMILARITY) return []

  const cutoff = Math.max(
    RAG_MIN_SIMILARITY,
    top.similarity - RAG_RELATIVE_MARGIN,
  )
  return sorted.slice(0, topK).filter((r) => r.similarity >= cutoff)
}

export function buildContext(
  results: RAGResult[],
  contextLength = 1000,
): string {
  if (results.length === 0) return ''
  return results
    .map((r, i) => `[参考资料${i + 1}]\n${r.text.slice(0, contextLength)}`)
    .join('\n\n')
}

// Cache-invalidating wrappers for UI mutations
export async function deleteKB(kbId: string): Promise<void> {
  await dbDeleteKB(kbId)
  invalidateKBCache()
}

export async function toggleKB(kbId: string, enabled: boolean): Promise<void> {
  await dbToggleKB(kbId, enabled)
  invalidateKBCache()
}

export async function renameKB(kbId: string, name: string): Promise<void> {
  await dbRenameKB(kbId, name)
}

export async function updateKBTags(
  kbId: string,
  tags: string[],
): Promise<void> {
  await dbUpdateKBTags(kbId, tags)
}

export async function updateChunkText(
  kbId: string,
  chunkId: string,
  text: string,
): Promise<void> {
  await dbUpdateChunkText(kbId, chunkId, text)
  invalidateKBCache()
}

export async function deleteChunk(
  kbId: string,
  chunkId: string,
): Promise<void> {
  await dbDeleteChunk(kbId, chunkId)
  invalidateKBCache()
}

export async function switchToSQLite(): Promise<string> {
  const path = await dbSwitchToSQLite()
  invalidateKBCache()
  return path
}

export async function reconnectFolder(): Promise<string | null> {
  const path = await dbReconnectFolder()
  invalidateKBCache()
  return path
}

export { getAllKBs }
export { initStorage, usingSQLite, getDisplayPath } from '../knowledgeBase/db'
