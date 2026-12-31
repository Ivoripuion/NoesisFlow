import Dexie, { Table } from 'dexie'
import { v4 as uuidv4 } from 'uuid'

import * as sqlite from './sqlite'
import type { KBMeta, KBChunk, KBChunkPreview, KnowledgeBase } from './types'

// --- IndexedDB fallback ---

class KBDB extends Dexie {
  kbs!: Table<KnowledgeBase>
  chunks!: Table<KBChunk>

  constructor() {
    super('flow-kb')
    this.version(1).stores({
      kbs: 'id, name, createdAt, chunkCount, enabled',
      chunks: 'id, kbId, pageNumber',
    })
  }
}

const kbDb = new KBDB()

// --- Storage routing ---

let _useSQLite = false

export async function initStorage(): Promise<boolean> {
  _useSQLite = await sqlite.tryInit()
  return _useSQLite
}

export function usingSQLite(): boolean {
  return _useSQLite
}

export async function switchToSQLite(): Promise<string> {
  const path = await sqlite.pickFolder()
  _useSQLite = true
  return path
}

export function getDisplayPath(): string {
  return sqlite.getDisplayPath()
}

export async function reconnectFolder(): Promise<string | null> {
  const path = await sqlite.reconnectFolder()
  if (path) _useSQLite = true
  return path
}

// --- Unified API (routes to active backend) ---

export async function getAllKBs(): Promise<KnowledgeBase[]> {
  if (_useSQLite) return sqlite.getAllKBs()
  return kbDb.kbs.orderBy('createdAt').reverse().toArray()
}

export async function getEnabledKBs(): Promise<KnowledgeBase[]> {
  if (_useSQLite) return sqlite.getEnabledKBs()
  // IndexedDB cannot index booleans, so `where('enabled').equals(1)` never
  // matches records stored with `enabled: true`. Filter in memory instead.
  const kbs = await kbDb.kbs.toArray()
  return kbs.filter((kb) => kb.enabled)
}

export async function addKB(name: string, meta?: KBMeta): Promise<string> {
  if (_useSQLite) return sqlite.addKB(name, meta)
  const id = uuidv4()
  await kbDb.kbs.add({
    id,
    name,
    createdAt: Date.now(),
    chunkCount: 0,
    enabled: true,
    meta,
  })
  return id
}

export async function getKB(kbId: string): Promise<KnowledgeBase | null> {
  if (_useSQLite) return sqlite.getKB(kbId)
  return (await kbDb.kbs.get(kbId)) ?? null
}

export async function createKBWithChunks(
  kbId: string,
  name: string,
  chunks: KBChunk[],
  meta: KBMeta,
): Promise<void> {
  if (_useSQLite) {
    await sqlite.createKBWithChunks(kbId, name, chunks, meta)
    return
  }
  await kbDb.transaction('rw', kbDb.kbs, kbDb.chunks, async () => {
    await kbDb.kbs.add({
      id: kbId,
      name,
      createdAt: Date.now(),
      chunkCount: chunks.length,
      enabled: true,
      tags: meta.tags,
      meta,
    })
    await kbDb.chunks.bulkAdd(chunks)
  })
}

export async function replaceKBChunks(
  kbId: string,
  chunks: KBChunk[],
  meta: KBMeta,
): Promise<void> {
  if (_useSQLite) {
    await sqlite.replaceKBChunks(kbId, chunks, meta)
    return
  }
  await kbDb.transaction('rw', kbDb.kbs, kbDb.chunks, async () => {
    await kbDb.chunks.where('kbId').equals(kbId).delete()
    await kbDb.chunks.bulkAdd(chunks)
    const updated = await kbDb.kbs.update(kbId, {
      chunkCount: chunks.length,
      tags: meta.tags,
      meta,
    })
    if (updated === 0) throw new Error('Knowledge base not found')
  })
}

export async function getChunkPreviews(
  kbId: string,
  limit = 100,
): Promise<KBChunkPreview[]> {
  if (_useSQLite) return sqlite.getChunkPreviews(kbId, limit)
  const rows = await kbDb.chunks
    .where('kbId')
    .equals(kbId)
    .limit(limit)
    .toArray()
  return rows
    .map(({ id, pageNumber, text }) => ({ id, pageNumber, text }))
    .sort((a, b) => a.pageNumber - b.pageNumber)
}

export async function searchChunkPreviews(
  kbId: string,
  query: string,
  limit = 50,
): Promise<KBChunkPreview[]> {
  if (_useSQLite) return sqlite.searchChunkPreviews(kbId, query, limit)
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return getChunkPreviews(kbId, limit)

  const rows = await kbDb.chunks
    .where('kbId')
    .equals(kbId)
    .filter((chunk) => chunk.text.toLowerCase().includes(trimmed))
    .limit(limit)
    .toArray()
  return rows
    .map(({ id, pageNumber, text }) => ({ id, pageNumber, text }))
    .sort((a, b) => a.pageNumber - b.pageNumber)
}

export async function bulkAddChunks(
  chunks: KBChunk[],
  kbId: string,
): Promise<void> {
  if (_useSQLite) {
    await sqlite.bulkAddChunks(chunks, kbId)
    return
  }
  await kbDb.chunks.bulkAdd(chunks)
  await kbDb.kbs.update(kbId, { chunkCount: chunks.length })
}

export async function deleteKB(kbId: string): Promise<void> {
  if (_useSQLite) {
    await sqlite.deleteKB(kbId)
    return
  }
  await kbDb.chunks.where('kbId').equals(kbId).delete()
  await kbDb.kbs.delete(kbId)
}

export async function renameKB(kbId: string, name: string): Promise<void> {
  if (_useSQLite) {
    await sqlite.renameKB(kbId, name)
    return
  }
  await kbDb.kbs.update(kbId, { name })
}

export async function toggleKB(kbId: string, enabled: boolean): Promise<void> {
  if (_useSQLite) {
    await sqlite.toggleKB(kbId, enabled)
    return
  }
  await kbDb.kbs.update(kbId, { enabled })
}

export async function updateKBTags(
  kbId: string,
  tags: string[],
): Promise<void> {
  if (_useSQLite) {
    await sqlite.updateKBTags(kbId, tags)
    return
  }
  const existing = await kbDb.kbs.get(kbId)
  if (!existing) return
  const cleanTags = [
    ...new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0)),
  ]
  const nextMeta: KBMeta = {
    embeddingModel: existing.meta?.embeddingModel ?? '',
    dimension: existing.meta?.dimension ?? 0,
    chunkingMode: existing.meta?.chunkingMode ?? 'paragraph',
    entryCount: existing.meta?.entryCount ?? 0,
    failedChunks: existing.meta?.failedChunks ?? 0,
    ...existing.meta,
    tags: cleanTags,
    updatedAt: Date.now(),
  }
  await kbDb.kbs.update(kbId, { tags: cleanTags, meta: nextMeta })
}

export async function updateChunkText(
  kbId: string,
  chunkId: string,
  text: string,
): Promise<void> {
  if (_useSQLite) {
    await sqlite.updateChunkText(kbId, chunkId, text)
    return
  }
  await kbDb.transaction('rw', kbDb.kbs, kbDb.chunks, async () => {
    await kbDb.chunks.update(chunkId, { text })
    const existing = await kbDb.kbs.get(kbId)
    if (existing?.meta) {
      await kbDb.kbs.update(kbId, {
        meta: { ...existing.meta, updatedAt: Date.now() },
      })
    }
  })
}

export async function deleteChunk(
  kbId: string,
  chunkId: string,
): Promise<void> {
  if (_useSQLite) {
    await sqlite.deleteChunk(kbId, chunkId)
    return
  }
  await kbDb.transaction('rw', kbDb.kbs, kbDb.chunks, async () => {
    await kbDb.chunks.delete(chunkId)
    const count = await kbDb.chunks.where('kbId').equals(kbId).count()
    const existing = await kbDb.kbs.get(kbId)
    await kbDb.kbs.update(kbId, {
      chunkCount: count,
      ...(existing?.meta
        ? { meta: { ...existing.meta, updatedAt: Date.now() } }
        : {}),
    })
  })
}

export async function updateKBEmbeddings(
  kbId: string,
  embeddings: Map<string, Float32Array>,
  embeddingModel: string,
  dimension: number,
  failedChunks = 0,
): Promise<void> {
  if (_useSQLite) {
    await sqlite.updateKBEmbeddings(
      kbId,
      embeddings,
      embeddingModel,
      dimension,
      failedChunks,
    )
    return
  }
  await kbDb.transaction('rw', kbDb.kbs, kbDb.chunks, async () => {
    const existing = await kbDb.kbs.get(kbId)
    if (!existing) throw new Error('Knowledge base not found')
    for (const [chunkId, vec] of embeddings) {
      await kbDb.chunks.update(chunkId, { embedding: vec })
    }
    const nextMeta: KBMeta = {
      chunkingMode: existing.meta?.chunkingMode ?? 'paragraph',
      entryCount: existing.meta?.entryCount ?? 0,
      ...existing.meta,
      embeddingModel,
      dimension,
      indexMode: dimension > 0 ? 'hybrid' : 'keyword',
      failedChunks,
      updatedAt: Date.now(),
    }
    await kbDb.kbs.update(kbId, { meta: nextMeta })
  })
}

export async function getChunksByKB(kbId: string): Promise<KBChunk[]> {
  if (_useSQLite) return sqlite.getChunksByKB(kbId)
  return kbDb.chunks.where('kbId').equals(kbId).toArray()
}

export async function getAllEnabledChunks(): Promise<KBChunk[]> {
  if (_useSQLite) return sqlite.getAllEnabledChunks()
  const enabledKBs = await getEnabledKBs()
  const chunkArrays = await Promise.all(
    enabledKBs.map((kb) => getChunksByKB(kb.id)),
  )
  return chunkArrays.flat()
}
