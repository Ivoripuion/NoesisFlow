import type { Database, SqlJsStatic } from 'sql.js'
import { v4 as uuidv4 } from 'uuid'

import type { KBMeta, KBChunk, KBChunkPreview, KnowledgeBase } from './types'

// File System Access API types (not in project's older DOM lib)
interface DirHandle extends FileSystemDirectoryHandle {
  queryPermission(opts: {
    mode: 'read' | 'readwrite'
  }): Promise<PermissionState>
  requestPermission(opts: {
    mode: 'read' | 'readwrite'
  }): Promise<PermissionState>
}
interface FileHandle extends FileSystemFileHandle {
  createWritable(): Promise<{
    write(data: Uint8Array): Promise<void>
    close(): Promise<void>
  }>
}
type AnyDirHandle = DirHandle & FileSystemDirectoryHandle
type AnyFileHandle = FileHandle & FileSystemFileHandle

function toBlob(embedding: Float32Array): Uint8Array {
  // Create a copy of the buffer to avoid detachment issues
  const copy = new Float32Array(embedding.length)
  copy.set(embedding)
  return new Uint8Array(copy.buffer)
}

function toEmbedding(blob: Uint8Array): Float32Array {
  // Zero-copy view when already 4-byte aligned (sql.js stmt.get() returns a
  // fresh copied Uint8Array detached from the WASM heap).
  if (blob.byteOffset % 4 === 0 && blob.byteLength % 4 === 0) {
    return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength >>> 2)
  }
  return new Float32Array(
    blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength),
  )
}

const DB_FILE = 'knowledge.db'
const HANDLE_KEY = 'kb_dir_handle'

let db: Database | null = null
let _displayPath = ''

export function getDisplayPath(): string {
  return _displayPath
}

async function openHandleStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('kb_handle_store', 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('handles')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function getStoredHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const idb = await openHandleStore()
    const handle = await new Promise<any>((resolve) => {
      const tx = idb.transaction('handles', 'readonly')
      const store = tx.objectStore('handles')
      const req = store.get(HANDLE_KEY)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    })
    if (!handle?.handle) return null
    return handle.handle
  } catch {
    return null
  }
}

async function saveStoredHandle(
  handle: FileSystemDirectoryHandle,
): Promise<void> {
  const idb = await openHandleStore()
  const tx = idb.transaction('handles', 'readwrite')
  const store = tx.objectStore('handles')
  store.put({ handle, displayPath: handle.name }, HANDLE_KEY)
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
  })
}

let sqlPromise: Promise<SqlJsStatic> | null = null

/**
 * Pre-fetch the WASM bytes ourselves and hand them to sql.js as `wasmBinary`.
 * sql.js/emscripten's own loader relies on `instantiateStreaming` + XHR, which
 * some environments (service workers, antivirus, MIME quirks) reject even when
 * the file is served correctly. Fetching the buffer directly is far more
 * reliable; if this fetch fails we fall back to emscripten's default loader.
 */
async function loadWasmBinary(): Promise<ArrayBuffer | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null
  try {
    // Absolute path: public/ assets are served from the site root even when
    // the reader is mounted under a locale prefix (e.g. /zh-CN).
    const url = new URL('/sql-wasm.wasm', window.location.origin).toString()
    const res = await fetch(url, {
      cache: 'no-store',
      credentials: 'same-origin',
    })
    if (!res.ok) {
      throw new Error(
        `Failed to load sql-wasm.wasm (${res.status} ${res.statusText})`,
      )
    }
    return await res.arrayBuffer()
  } catch (error) {
    console.warn(
      '[KB] preloading sql-wasm.wasm failed, falling back to sql.js loader',
      error,
    )
    return null
  }
}

function initSQL(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = Promise.all([import('sql.js'), loadWasmBinary()])
      .then(([module, wasmBinary]) => {
        const initSqlJs = module.default
        // Self-hosted in public/ so the reader works offline.
        const config = wasmBinary
          ? { wasmBinary }
          : { locateFile: (file: string) => `/${file}` }
        return initSqlJs(config as any)
      })
      .catch((error) => {
        // Allow a later retry if the WASM failed to load.
        sqlPromise = null
        throw error
      })
  }
  return sqlPromise
}

async function readFile(
  dirHandle: FileSystemDirectoryHandle,
  name: string,
): Promise<Uint8Array | null> {
  try {
    const fileHandle = await dirHandle.getFileHandle(name)
    const file = await fileHandle.getFile()
    const buf = await file.arrayBuffer()
    return new Uint8Array(buf)
  } catch {
    return null
  }
}

async function writeFile(
  dirHandle: FileSystemDirectoryHandle,
  name: string,
  data: Uint8Array,
): Promise<void> {
  const fileHandle = (await dirHandle.getFileHandle(name, {
    create: true,
  })) as AnyFileHandle
  const writable = await fileHandle.createWritable()
  await writable.write(data)
  await writable.close()
}

// Sequential write lock to prevent concurrent saveDB calls from corrupting the file
let _saveLock: Promise<void> = Promise.resolve()

async function saveDB(): Promise<void> {
  if (!db) return

  // Chain saves sequentially; fire-and-forget calls won't overlap with awaited ones
  const lock = _saveLock
  let release: () => void
  _saveLock = new Promise<void>((resolve) => {
    release = resolve
  })

  await lock

  try {
    const handle = await getStoredHandle()
    if (!handle) return
    const data = db.export()
    await writeFile(handle, DB_FILE, data)
  } finally {
    release!()
  }
}

async function createSchema(): Promise<void> {
  if (!db) return
  db.run(`
    CREATE TABLE IF NOT EXISTS kbs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      chunkCount INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      meta TEXT
    )
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS chunks (
      id TEXT PRIMARY KEY,
      kbId TEXT NOT NULL,
      pageNumber INTEGER NOT NULL,
      text TEXT NOT NULL,
      embedding BLOB NOT NULL,
      FOREIGN KEY (kbId) REFERENCES kbs(id) ON DELETE CASCADE
    )
  `)
  db.run('CREATE INDEX IF NOT EXISTS idx_chunks_kbId ON chunks(kbId)')
}

function hasColumn(table: string, column: string): boolean {
  if (!db) return false
  const result = db.exec(`PRAGMA table_info(${table})`)
  const values = result[0]?.values ?? []
  return values.some((row) => String(row[1]) === column)
}

/**
 * Create the schema and apply additive migrations for existing databases.
 * This must be idempotent: it may run on every init/reconnect.
 */
async function ensureSchema(): Promise<void> {
  if (!db) return
  await createSchema()
  if (!hasColumn('kbs', 'meta')) {
    db.run('ALTER TABLE kbs ADD COLUMN meta TEXT')
    await saveDB()
  }
}

function parseMeta(raw: unknown): KBMeta | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object') return undefined
    return value as KBMeta
  } catch {
    return undefined
  }
}

// --- Public API ---

/**
 * Check if a folder has been selected and a SQLite database is available.
 */
export async function isSQLiteReady(): Promise<boolean> {
  if (db) return true
  const handle = await getStoredHandle()
  if (!handle) return false

  // Verify we still have permission
  const dHandle = handle as AnyDirHandle
  const permission =
    (await dHandle.queryPermission({ mode: 'readwrite' })) === 'granted'
  if (!permission) return false

  return true
}

/**
 * Initialize SQLite storage from a previously saved folder handle.
 * Returns true if successfully initialized, false if fallback needed.
 */
export async function tryInit(): Promise<boolean> {
  if (db) {
    console.log('[KB] SQLite already initialized')
    return true
  }

  const handle = await getStoredHandle()
  if (!handle) {
    console.log(
      '[KB] No stored folder handle found (first run or storage cleared)',
    )
    return false
  }

  // Set display path early so UI knows a handle exists even if permission fails
  _displayPath = handle.name

  try {
    const dHandle = handle as AnyDirHandle
    const permission =
      (await dHandle.queryPermission({ mode: 'readwrite' })) === 'granted'
    if (!permission) {
      console.log(
        '[KB] Folder permission not granted (browser may need re-authorization)',
      )
      return false
    }

    const SQL = await initSQL()
    console.log('[KB] sql.js WASM loaded')

    const existingData = await readFile(handle, DB_FILE)
    if (existingData) {
      db = new SQL.Database(existingData)
      console.log(`[KB] Loaded knowledge.db (${existingData.length} bytes)`)
    } else {
      db = new SQL.Database()
      console.log('[KB] Created new knowledge.db')
    }
    await ensureSchema()
    await saveDB()
    return true
  } catch (err) {
    console.error('[KB] init error:', err)
    return false
  }
}

/**
 * Pick a folder and initialize SQLite storage there.
 * Must be called from a user gesture (click handler).
 */
/**
 * Re-authorize an existing folder handle (e.g., after browser restart).
 * Must be called from a user gesture (click handler).
 */
export async function reconnectFolder(): Promise<string | null> {
  if (db) return _displayPath

  const handle = await getStoredHandle()
  if (!handle) return null

  try {
    const dHandle = handle as AnyDirHandle
    const permission =
      (await dHandle.requestPermission({ mode: 'readwrite' })) === 'granted'
    if (!permission) return null

    _displayPath = handle.name

    const SQL = await initSQL()
    const existingData = await readFile(handle, DB_FILE)
    if (existingData) {
      db = new SQL.Database(existingData)
      console.log(
        `[KB] Reconnected, loaded knowledge.db (${existingData.length} bytes)`,
      )
    } else {
      db = new SQL.Database()
      console.log('[KB] Reconnected, created new knowledge.db')
    }
    await ensureSchema()
    await saveDB()
    return handle.name
  } catch (err) {
    console.error('[KB] reconnect error:', err)
    return null
  }
}

export async function pickFolder(): Promise<string> {
  try {
    const rawHandle = await (
      window as typeof window & {
        showDirectoryPicker(opts: { mode: 'readwrite' }): Promise<AnyDirHandle>
      }
    ).showDirectoryPicker({ mode: 'readwrite' })

    const handle = rawHandle as AnyDirHandle

    // Verify write permission for this tab
    const permission =
      (await handle.requestPermission({ mode: 'readwrite' })) === 'granted'
    if (!permission) {
      throw new Error('Folder permission denied')
    }

    await saveStoredHandle(handle)
    _displayPath = handle.name

    const SQL = await initSQL()
    db = new SQL.Database()
    await ensureSchema()
    await saveDB()

    return handle.name
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') {
      throw new Error('Folder selection cancelled')
    }
    throw err
  }
}

export async function getAllKBs(): Promise<KnowledgeBase[]> {
  if (!db) return []
  const stmt = db.prepare(
    'SELECT id, name, createdAt, chunkCount, enabled, meta FROM kbs ORDER BY createdAt DESC',
  )
  const results: KnowledgeBase[] = []
  while (stmt.step()) {
    const row = stmt.getAsObject()
    const meta = parseMeta(row.meta)
    results.push({
      id: row.id as string,
      name: row.name as string,
      createdAt: row.createdAt as number,
      chunkCount: row.chunkCount as number,
      enabled: (row.enabled as number) === 1,
      tags: meta?.tags,
      meta,
    })
  }
  stmt.free()
  return results
}

export async function getEnabledKBs(): Promise<KnowledgeBase[]> {
  const all = await getAllKBs()
  return all.filter((kb) => kb.enabled)
}

export async function addKB(name: string, meta?: KBMeta): Promise<string> {
  await tryInit()
  if (!db) throw new Error('No storage available')

  const id = uuidv4()
  db.run(
    'INSERT INTO kbs (id, name, createdAt, chunkCount, enabled, meta) VALUES (?, ?, ?, 0, 1, ?)',
    [id, name, Date.now(), meta ? JSON.stringify(meta) : null],
  )
  await saveDB()
  return id
}

export async function getKB(kbId: string): Promise<KnowledgeBase | null> {
  if (!db) return null
  const stmt = db.prepare(
    'SELECT id, name, createdAt, chunkCount, enabled, meta FROM kbs WHERE id = ?',
    [kbId],
  )
  try {
    if (!stmt.step()) return null
    const row = stmt.getAsObject()
    const meta = parseMeta(row.meta)
    return {
      id: row.id as string,
      name: row.name as string,
      createdAt: row.createdAt as number,
      chunkCount: row.chunkCount as number,
      enabled: (row.enabled as number) === 1,
      tags: meta?.tags,
      meta,
    }
  } finally {
    stmt.free()
  }
}

function insertChunks(chunks: KBChunk[]): void {
  if (!db) throw new Error('No storage available')
  const stmt = db.prepare(
    'INSERT INTO chunks (id, kbId, pageNumber, text, embedding) VALUES (?, ?, ?, ?, ?)',
  )
  try {
    for (const chunk of chunks) {
      stmt.run([
        chunk.id,
        chunk.kbId,
        chunk.pageNumber,
        chunk.text,
        toBlob(chunk.embedding),
      ])
    }
  } finally {
    stmt.free()
  }
}

export async function createKBWithChunks(
  kbId: string,
  name: string,
  chunks: KBChunk[],
  meta: KBMeta,
): Promise<void> {
  if (!db) throw new Error('No storage available')
  db.run('BEGIN')
  try {
    db.run(
      'INSERT INTO kbs (id, name, createdAt, chunkCount, enabled, meta) VALUES (?, ?, ?, ?, 1, ?)',
      [kbId, name, Date.now(), chunks.length, JSON.stringify(meta)],
    )
    insertChunks(chunks)
    db.run('COMMIT')
  } catch (err) {
    db.run('ROLLBACK')
    throw err
  }
  await saveDB()
}

export async function replaceKBChunks(
  kbId: string,
  chunks: KBChunk[],
  meta: KBMeta,
): Promise<void> {
  if (!db) throw new Error('No storage available')

  const check = db.prepare('SELECT 1 FROM kbs WHERE id = ?', [kbId])
  const exists = check.step()
  check.free()
  if (!exists) throw new Error('Knowledge base not found')

  db.run('BEGIN')
  try {
    db.run('DELETE FROM chunks WHERE kbId = ?', [kbId])
    insertChunks(chunks)
    db.run('UPDATE kbs SET chunkCount = ?, meta = ? WHERE id = ?', [
      chunks.length,
      JSON.stringify(meta),
      kbId,
    ])
    db.run('COMMIT')
  } catch (err) {
    db.run('ROLLBACK')
    throw err
  }
  await saveDB()
}

export async function getChunkPreviews(
  kbId: string,
  limit = 100,
): Promise<KBChunkPreview[]> {
  if (!db) return []
  const stmt = db.prepare(
    'SELECT id, pageNumber, text FROM chunks WHERE kbId = ? ORDER BY pageNumber, id LIMIT ?',
    [kbId, limit],
  )
  const results: KBChunkPreview[] = []
  while (stmt.step()) {
    const row = stmt.getAsObject()
    results.push({
      id: String(row.id),
      pageNumber: Number(row.pageNumber),
      text: String(row.text),
    })
  }
  stmt.free()
  return results
}

export async function searchChunkPreviews(
  kbId: string,
  query: string,
  limit = 50,
): Promise<KBChunkPreview[]> {
  if (!db) return []
  const trimmed = query.trim()
  if (!trimmed) return getChunkPreviews(kbId, limit)

  const escaped = trimmed.replace(/[!%_]/g, '!$&')
  const stmt = db.prepare(
    "SELECT id, pageNumber, text FROM chunks WHERE kbId = ? AND text LIKE ? ESCAPE '!' ORDER BY pageNumber, id LIMIT ?",
    [kbId, `%${escaped}%`, limit],
  )
  const results: KBChunkPreview[] = []
  while (stmt.step()) {
    const row = stmt.getAsObject()
    results.push({
      id: String(row.id),
      pageNumber: Number(row.pageNumber),
      text: String(row.text),
    })
  }
  stmt.free()
  return results
}

export async function bulkAddChunks(
  chunks: KBChunk[],
  kbId: string,
): Promise<void> {
  if (!db) throw new Error('No storage available')

  const insertStmt = db.prepare(
    'INSERT INTO chunks (id, kbId, pageNumber, text, embedding) VALUES (?, ?, ?, ?, ?)',
  )
  for (const chunk of chunks) {
    insertStmt.run([
      chunk.id,
      chunk.kbId!,
      chunk.pageNumber,
      chunk.text,
      toBlob(chunk.embedding),
    ])
  }
  insertStmt.free()

  db.run('UPDATE kbs SET chunkCount = ? WHERE id = ?', [chunks.length, kbId])
  await saveDB()
}

export async function deleteKB(kbId: string): Promise<void> {
  if (!db) return
  db.run('DELETE FROM chunks WHERE kbId = ?', [kbId])
  db.run('DELETE FROM kbs WHERE id = ?', [kbId])
  await saveDB()
}

export async function renameKB(kbId: string, name: string): Promise<void> {
  if (!db) return
  db.run('UPDATE kbs SET name = ? WHERE id = ?', [name, kbId])
  await saveDB()
}

export async function toggleKB(kbId: string, enabled: boolean): Promise<void> {
  if (!db) return
  db.run('UPDATE kbs SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, kbId])
  // Fire-and-forget: don't block UI on writing the full DB to disk
  saveDB().catch(console.error)
}

export async function updateKBTags(
  kbId: string,
  tags: string[],
): Promise<void> {
  if (!db) return
  const existing = await getKB(kbId)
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
  db.run('UPDATE kbs SET meta = ? WHERE id = ?', [
    JSON.stringify(nextMeta),
    kbId,
  ])
  await saveDB()
}

export async function updateChunkText(
  kbId: string,
  chunkId: string,
  text: string,
): Promise<void> {
  if (!db) return
  const existing = await getKB(kbId)
  db.run('UPDATE chunks SET text = ? WHERE id = ? AND kbId = ?', [
    text,
    chunkId,
    kbId,
  ])
  if (existing?.meta) {
    const nextMeta: KBMeta = { ...existing.meta, updatedAt: Date.now() }
    db.run('UPDATE kbs SET meta = ? WHERE id = ?', [
      JSON.stringify(nextMeta),
      kbId,
    ])
  }
  await saveDB()
}

export async function deleteChunk(
  kbId: string,
  chunkId: string,
): Promise<void> {
  if (!db) return
  const existing = await getKB(kbId)
  db.run('DELETE FROM chunks WHERE id = ? AND kbId = ?', [chunkId, kbId])
  const countRes = db.exec(
    `SELECT COUNT(*) FROM chunks WHERE kbId = '${kbId.replace(/'/g, "''")}'`,
  )
  const nextCount = Number(countRes[0]?.values?.[0]?.[0] ?? 0)
  if (existing?.meta) {
    const nextMeta: KBMeta = { ...existing.meta, updatedAt: Date.now() }
    db.run('UPDATE kbs SET chunkCount = ?, meta = ? WHERE id = ?', [
      nextCount,
      JSON.stringify(nextMeta),
      kbId,
    ])
  } else {
    db.run('UPDATE kbs SET chunkCount = ? WHERE id = ?', [nextCount, kbId])
  }
  await saveDB()
}

export async function updateKBEmbeddings(
  kbId: string,
  embeddings: Map<string, Float32Array>,
  embeddingModel: string,
  dimension: number,
  failedChunks = 0,
): Promise<void> {
  if (!db) throw new Error('No storage available')
  const existing = await getKB(kbId)
  if (!existing) throw new Error('Knowledge base not found')

  db.run('BEGIN')
  try {
    const stmt = db.prepare(
      'UPDATE chunks SET embedding = ? WHERE id = ? AND kbId = ?',
    )
    try {
      for (const [chunkId, vec] of embeddings) {
        stmt.run([toBlob(vec), chunkId, kbId])
      }
    } finally {
      stmt.free()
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
    db.run('UPDATE kbs SET meta = ? WHERE id = ?', [
      JSON.stringify(nextMeta),
      kbId,
    ])
    db.run('COMMIT')
  } catch (err) {
    db.run('ROLLBACK')
    throw err
  }
  await saveDB()
}

export async function getChunksByKB(kbId: string): Promise<KBChunk[]> {
  if (!db) return []
  const stmt = db.prepare(
    'SELECT id, kbId, pageNumber, text, embedding FROM chunks WHERE kbId = ?',
    [kbId],
  )
  const results: KBChunk[] = []
  while (stmt.step()) {
    try {
      const row = stmt.get()
      // Validate row data
      if (!row || row.length < 5) {
        console.warn('[KB] Skipping invalid row:', row)
        continue
      }
      const id = row[0]
      const kbIdVal = row[1]
      const pageNumber = row[2]
      const text = row[3]
      const embeddingBlob = row[4]

      // Validate text is a string
      if (typeof text !== 'string' || !text) {
        console.warn('[KB] Skipping chunk with invalid text:', {
          id,
          text: typeof text,
        })
        continue
      }

      // Validate and convert embedding using the fixed toEmbedding function
      if (!(embeddingBlob instanceof Uint8Array)) {
        console.warn('[KB] Skipping chunk with invalid embedding type:', {
          id,
          type: typeof embeddingBlob,
        })
        continue
      }

      results.push({
        id: String(id),
        kbId: String(kbIdVal),
        pageNumber: Number(pageNumber),
        text: text,
        embedding: toEmbedding(embeddingBlob),
      })
    } catch (err) {
      console.error('[KB] Error processing row:', err)
    }
  }
  stmt.free()
  return results
}

export async function getAllEnabledChunks(): Promise<KBChunk[]> {
  if (!db) return []
  const enabledKBs = await getEnabledKBs()
  console.log(`[KB] Found ${enabledKBs.length} enabled KBs`)
  const chunkArrays = await Promise.all(
    enabledKBs.map((kb) => getChunksByKB(kb.id)),
  )
  const total = chunkArrays.reduce((sum, arr) => sum + arr.length, 0)
  console.log(
    `[KB] Loaded ${total} total chunks from ${chunkArrays.length} KBs`,
  )
  return chunkArrays.flat()
}
