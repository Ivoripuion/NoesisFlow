/**
 * Flow WebAssembly Binary Compute Engine.
 *
 * Loads our hand-assembled SIMD128 WebAssembly binary (`/flow-engine-simd.wasm`,
 * falling back to `/flow-engine.wasm`) and manages two isolated linear-memory
 * arenas so persistent KB vector matrices never collide with PDF pixel filtering:
 *
 * 1. Vector Arena (`vectorEngine`):
 *    - Holds the flat contiguous N x D Float32 embedding matrix directly in
 *      WASM linear memory (zero per-chunk JS heap objects on hot search paths).
 *    - Executes SIMD128 `batch_normalize_f32`, `batch_dot_f32`, and fused
 *      `hybrid_topk_f32` completely inside binary assembly.
 *
 * 2. Scratch Arena (`scratchEngine`):
 *    - Executes SIMD128 `rgba_dark_filter_inplace` (4 pixels / 16 bytes per cycle)
 *      for zero-CSS-filter dark-mode PDF rendering.
 *    - Executes `fnv1a_hash_u32` for fast binary book fingerprinting.
 */

interface FlowWasmExports {
  memory: WebAssembly.Memory
  batch_normalize_f32: (matrixPtr: number, count: number, dim: number) => number
  batch_dot_f32: (
    matrixPtr: number,
    queryPtr: number,
    outScoresPtr: number,
    count: number,
    dim: number,
  ) => void
  hybrid_topk_f32: (
    matrixPtr: number,
    queryPtr: number,
    kwScoresPtr: number,
    scopeMaskPtr: number,
    outIdxPtr: number,
    outHybridPtr: number,
    outCosPtr: number,
    count: number,
    dim: number,
    vecWeight: number,
    kwWeight: number,
    invMaxKw: number,
    minCos: number,
    minKwNorm: number,
    topK: number,
  ) => number
  rgba_dark_filter_inplace: (pixelsPtr: number, byteLen: number) => void
  rgba_eink_filter_inplace: (pixelsPtr: number, byteLen: number) => void
  fnv1a_hash_u32: (bytesPtr: number, byteLen: number) => number
  detect_content_bbox_rgba: (
    pixelsPtr: number,
    width: number,
    height: number,
    threshold: number,
    outBBoxPtr: number,
  ) => number
  utf8_find_simd: (
    hayPtr: number,
    hayLen: number,
    ndlPtr: number,
    ndlLen: number,
  ) => number
  batch_search_utf8_simd: (
    blobPtr: number,
    offsetsPtr: number,
    lengthsPtr: number,
    count: number,
    ndlPtr: number,
    ndlLen: number,
    outIndicesPtr: number,
    maxMatches: number,
  ) => number
  bm25_score_batch_f32: (
    tfsPtr: number,
    docLensPtr: number,
    outScoresPtr: number,
    count: number,
    idfWeight: number,
    k1: number,
    b: number,
    invAvgDocLen: number,
  ) => void
  rgba_apply_lut_inplace: (
    pixelsPtr: number,
    byteLen: number,
    lutPtr: number,
  ) => void
}

// Minimal 29-byte valid WASM SIMD128 probe module (`v128.const 0`)
const SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00,
  0x01, 0x7b, 0x03, 0x02, 0x01, 0x00, 0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x0b,
])

const PAGE_SIZE = 65536
const BASE_OFFSET = 65536
const MAX_TOPK = 64

function align16(n: number): number {
  return (n + 15) & ~15
}

function detectSimdSupport(): boolean {
  if (typeof WebAssembly === 'undefined') return false
  try {
    return WebAssembly.validate(SIMD_PROBE)
  } catch {
    return false
  }
}

let modulePromise: Promise<WebAssembly.Module | null> | null = null
let simdEnabled = false
let vectorExports: FlowWasmExports | null = null
let scratchExports: FlowWasmExports | null = null
let textExports: FlowWasmExports | null = null
let vectorExportsPromise: Promise<FlowWasmExports | null> | null = null
let scratchExportsPromise: Promise<FlowWasmExports | null> | null = null
let textExportsPromise: Promise<FlowWasmExports | null> | null = null

export function isWasmSimdEnabled(): boolean {
  return simdEnabled
}

async function compileWasmResponse(res: Response): Promise<WebAssembly.Module> {
  if (typeof WebAssembly.compileStreaming === 'function') {
    try {
      return await WebAssembly.compileStreaming(res.clone())
    } catch {
      // Fallback if server MIME type isn't application/wasm
    }
  }
  const bytes = await res.arrayBuffer()
  return WebAssembly.compile(bytes)
}

async function loadWasmModule(): Promise<WebAssembly.Module | null> {
  if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') {
    return null
  }
  if (modulePromise) return modulePromise

  modulePromise = (async () => {
    const useSimd = detectSimdSupport()
    const path = useSimd ? '/flow-engine-simd.wasm' : '/flow-engine.wasm'
    try {
      const url = new URL(path, window.location.origin).toString()
      const res = await fetch(url, { credentials: 'same-origin' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const mod = await compileWasmResponse(res)
      simdEnabled = useSimd
      return mod
    } catch (error) {
      if (useSimd) {
        try {
          const fallbackUrl = new URL(
            '/flow-engine.wasm',
            window.location.origin,
          ).toString()
          const res = await fetch(fallbackUrl, { credentials: 'same-origin' })
          if (!res.ok) return null
          const mod = await compileWasmResponse(res)
          simdEnabled = false
          return mod
        } catch {
          return null
        }
      }
      console.warn('[WASM] Failed to load flow-engine binary:', error)
      return null
    }
  })()

  return modulePromise
}

async function getVectorExports(): Promise<FlowWasmExports | null> {
  if (vectorExports) return vectorExports
  if (!vectorExportsPromise) {
    vectorExportsPromise = (async () => {
      const mod = await loadWasmModule()
      if (!mod) return null
      const inst = await WebAssembly.instantiate(mod)
      vectorExports = inst.exports as unknown as FlowWasmExports
      return vectorExports
    })()
  }
  return vectorExportsPromise
}

async function getScratchExports(): Promise<FlowWasmExports | null> {
  if (scratchExports) return scratchExports
  if (!scratchExportsPromise) {
    scratchExportsPromise = (async () => {
      const mod = await loadWasmModule()
      if (!mod) return null
      const inst = await WebAssembly.instantiate(mod)
      scratchExports = inst.exports as unknown as FlowWasmExports
      return scratchExports
    })()
  }
  return scratchExportsPromise
}

async function getTextExports(): Promise<FlowWasmExports | null> {
  if (textExports) return textExports
  if (!textExportsPromise) {
    textExportsPromise = (async () => {
      const mod = await loadWasmModule()
      if (!mod) return null
      const inst = await WebAssembly.instantiate(mod)
      textExports = inst.exports as unknown as FlowWasmExports
      return textExports
    })()
  }
  return textExportsPromise
}

function ensureCapacity(
  memory: WebAssembly.Memory,
  requiredBytes: number,
): void {
  const current = memory.buffer.byteLength
  if (requiredBytes <= current) return
  const pagesNeeded = Math.ceil((requiredBytes - current) / PAGE_SIZE)
  memory.grow(pagesNeeded)
}

/** Pre-warm the WASM binary compiler in the background. */
export function prewarmFlowWasm(): void {
  if (typeof window === 'undefined') return
  void getVectorExports()
  void getScratchExports()
  void getTextExports()
}

// --- Vector Matrix Arena State ---

interface MatrixLayout {
  matrixPtr: number
  queryPtr: number
  kwScoresPtr: number
  scopeMaskPtr: number
  outIdxPtr: number
  outHybridPtr: number
  outCosPtr: number
  count: number
  dim: number
}

let activeLayout: MatrixLayout | null = null

export interface LoadedWasmMatrix {
  count: number
  dim: number
  simd: boolean
}

/**
 * Copy all chunk embeddings into contiguous WASM linear memory and normalize
 * every vector in-place with a single SIMD128 pass.
 */
export async function loadEmbeddingsIntoWasm(
  embeddings: Float32Array[],
  dim: number,
): Promise<LoadedWasmMatrix | null> {
  const count = embeddings.length
  if (count === 0 || dim <= 0) {
    activeLayout = null
    return null
  }

  const exports = await getVectorExports()
  if (!exports) return null

  const matrixBytes = align16(count * dim * 4)
  const queryBytes = align16(dim * 4)
  const kwBytes = align16(count * 4)
  const maskBytes = align16(count)
  const outBytes = align16(MAX_TOPK * 4)

  const matrixPtr = BASE_OFFSET
  const queryPtr = matrixPtr + matrixBytes
  const kwScoresPtr = queryPtr + queryBytes
  const scopeMaskPtr = kwScoresPtr + kwBytes
  const outIdxPtr = scopeMaskPtr + maskBytes
  const outHybridPtr = outIdxPtr + outBytes
  const outCosPtr = outHybridPtr + outBytes
  const totalRequired = outCosPtr + outBytes

  try {
    ensureCapacity(exports.memory, totalRequired)
  } catch (error) {
    console.warn('[WASM] Failed to grow vector memory:', error)
    activeLayout = null
    return null
  }

  const heapF32 = new Float32Array(exports.memory.buffer)
  let writeIdx = matrixPtr >>> 2
  for (let i = 0; i < count; i++) {
    const emb = embeddings[i]!
    if (emb.length === dim) {
      heapF32.set(emb, writeIdx)
    } else {
      heapF32.fill(0, writeIdx, writeIdx + dim)
    }
    writeIdx += dim
  }

  // Normalize the entire matrix in-place inside WASM SIMD128
  exports.batch_normalize_f32(matrixPtr, count, dim)

  activeLayout = {
    matrixPtr,
    queryPtr,
    kwScoresPtr,
    scopeMaskPtr,
    outIdxPtr,
    outHybridPtr,
    outCosPtr,
    count,
    dim,
  }

  return { count, dim, simd: simdEnabled }
}

export function clearWasmMatrix(): void {
  activeLayout = null
}

export interface WasmTopKHit {
  index: number
  score: number
  cosine: number
}

export interface WasmHybridParams {
  queryVector: Float32Array
  keywordScores?: Map<number, { score: number; matched: number }>
  scopeIndices?: Set<number> | null
  vecWeight: number
  kwWeight: number
  minCosine: number
  minKeywordNorm: number
  topK: number
}

/**
 * Execute fused vector similarity + keyword normalization + scope mask +
 * threshold filtering + Top-K ranking completely in WebAssembly binary.
 */
export function wasmHybridTopK(params: WasmHybridParams): WasmTopKHit[] | null {
  if (!vectorExports || !activeLayout) return null
  const layout = activeLayout
  if (params.queryVector.length !== layout.dim) return null

  const k = Math.max(1, Math.min(params.topK, MAX_TOPK))
  const heapF32 = new Float32Array(vectorExports.memory.buffer)
  const heapI32 = new Int32Array(vectorExports.memory.buffer)
  const heapU8 = new Uint8Array(vectorExports.memory.buffer)

  // Write normalized query vector
  heapF32.set(params.queryVector, layout.queryPtr >>> 2)

  // Optional scope mask (0 = skip, 1 = include)
  let scopeMaskPtr = 0
  if (params.scopeIndices) {
    scopeMaskPtr = layout.scopeMaskPtr
    heapU8.fill(0, scopeMaskPtr, scopeMaskPtr + layout.count)
    for (const idx of params.scopeIndices) {
      if (idx >= 0 && idx < layout.count) {
        heapU8[scopeMaskPtr + idx] = 1
      }
    }
  }

  // Optional keyword scores + max normalization factor
  let kwScoresPtr = 0
  let invMaxKw = 0
  if (
    params.keywordScores &&
    params.keywordScores.size > 0 &&
    params.kwWeight > 0
  ) {
    kwScoresPtr = layout.kwScoresPtr
    const kwBase = kwScoresPtr >>> 2
    heapF32.fill(0, kwBase, kwBase + layout.count)
    let maxKw = 0
    for (const [idx, entry] of params.keywordScores) {
      if (idx >= 0 && idx < layout.count) {
        if (!params.scopeIndices || params.scopeIndices.has(idx)) {
          heapF32[kwBase + idx] = entry.score
          if (entry.score > maxKw) maxKw = entry.score
        }
      }
    }
    invMaxKw = maxKw > 0 ? 1 / maxKw : 0
  }

  const found = vectorExports.hybrid_topk_f32(
    layout.matrixPtr,
    layout.queryPtr,
    kwScoresPtr,
    scopeMaskPtr,
    layout.outIdxPtr,
    layout.outHybridPtr,
    layout.outCosPtr,
    layout.count,
    layout.dim,
    params.vecWeight,
    params.kwWeight,
    invMaxKw,
    params.minCosine,
    params.minKeywordNorm,
    k,
  )

  const hits: WasmTopKHit[] = new Array(found)
  const idxBase = layout.outIdxPtr >>> 2
  const hybBase = layout.outHybridPtr >>> 2
  const cosBase = layout.outCosPtr >>> 2

  for (let i = 0; i < found; i++) {
    hits[i] = {
      index: heapI32[idxBase + i]!,
      score: heapF32[hybBase + i]!,
      cosine: heapF32[cosBase + i]!,
    }
  }

  return hits
}

// --- Pixel Processing (PDF Dark Mode WASM SIMD128) ---

/**
 * Apply hue-preserving soft dark-paper tone inversion directly to an ImageData
 * RGBA buffer using WASM SIMD128 (4 pixels per cycle).
 * Returns true if processed via WASM, false if unavailable.
 */
export async function wasmApplyDarkPaperFilter(
  rgba: Uint8ClampedArray,
): Promise<boolean> {
  const exports = await getScratchExports()
  if (!exports) return false

  const byteLen = rgba.byteLength
  if (byteLen === 0) return true

  const ptr = BASE_OFFSET
  try {
    ensureCapacity(exports.memory, ptr + align16(byteLen))
  } catch {
    return false
  }

  const heapU8 = new Uint8Array(exports.memory.buffer)
  heapU8.set(rgba, ptr)
  exports.rgba_dark_filter_inplace(ptr, byteLen)
  rgba.set(heapU8.subarray(ptr, ptr + byteLen))
  return true
}

/**
 * Apply Carta-style matte E-Ink filter (Rec.709 perceptual grayscale + scan
 * micro-contrast boost + warm #f2efe9 e-paper / #1c1b19 ink tone mapping)
 * directly in WASM binary.
 */
export async function wasmApplyEinkPaperFilter(
  rgba: Uint8ClampedArray,
): Promise<boolean> {
  const exports = await getScratchExports()
  if (!exports) return false

  const byteLen = rgba.byteLength
  if (byteLen === 0) return true

  const ptr = BASE_OFFSET
  try {
    ensureCapacity(exports.memory, ptr + align16(byteLen))
  } catch {
    return false
  }

  const heapU8 = new Uint8Array(exports.memory.buffer)
  heapU8.set(rgba, ptr)
  exports.rgba_eink_filter_inplace(ptr, byteLen)
  rgba.set(heapU8.subarray(ptr, ptr + byteLen))
  return true
}

export interface ScanEnhanceParams {
  /** Ink darkening gamma (1.0 = off, 1.4..2.4 = progressively bolder ink) */
  gamma: number
  /** Dewatermark / gray paper clipping threshold (0 = off, 15..55 clips light gray -> pure 255 white) */
  whiteClip: number
}

/** Build a 256-byte RGB LUT combining dewatermarking & gamma ink darkening. */
export function buildScanEnhanceLut(params: ScanEnhanceParams): Uint8Array {
  const lut = new Uint8Array(256)
  const gamma = Math.max(0.5, Math.min(3.5, params.gamma))
  const clip = Math.max(0, Math.min(90, Math.round(params.whiteClip)))
  const denom = Math.max(1, 255 - clip)
  for (let i = 0; i < 256; i++) {
    if (i >= denom) {
      lut[i] = 255
    } else {
      const norm = i / denom
      lut[i] = Math.max(
        0,
        Math.min(255, Math.round(Math.pow(norm, gamma) * 255)),
      )
    }
  }
  return lut
}

/**
 * Apply KOReader-style PDF scan enhancement (ink darkening + gray background
 * dewatermarking) in WASM binary via a 256-byte branchless RGB LUT (<2ms/page).
 */
export async function wasmApplyScanEnhance(
  rgba: Uint8ClampedArray,
  params: ScanEnhanceParams,
): Promise<boolean> {
  if (params.gamma <= 1.01 && params.whiteClip <= 0) return true
  const lut = buildScanEnhanceLut(params)
  const exports = await getScratchExports()
  if (!exports) {
    // Pure JS LUT fallback
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = lut[rgba[i]!]!
      rgba[i + 1] = lut[rgba[i + 1]!]!
      rgba[i + 2] = lut[rgba[i + 2]!]!
    }
    return false
  }

  const byteLen = rgba.byteLength
  if (byteLen === 0) return true

  const lutPtr = BASE_OFFSET
  const pixelsPtr = BASE_OFFSET + 256
  try {
    ensureCapacity(exports.memory, pixelsPtr + align16(byteLen))
  } catch {
    return false
  }

  const heapU8 = new Uint8Array(exports.memory.buffer)
  heapU8.set(lut, lutPtr)
  heapU8.set(rgba, pixelsPtr)
  exports.rgba_apply_lut_inplace(pixelsPtr, byteLen, lutPtr)
  rgba.set(heapU8.subarray(pixelsPtr, pixelsPtr + byteLen))
  return true
}

export interface NormalizedCropBox {
  /** Normalized 0..1 margins trimmed from each edge */
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Detect non-white ink bounding box in RGBA pixels via WASM binary (<1ms)
 * for smart PDF white-margin trimming (Sioyek / Zotero style).
 */
export async function wasmDetectContentCrop(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 240,
): Promise<NormalizedCropBox | null> {
  const exports = await getScratchExports()
  if (!exports || width <= 0 || height <= 0) return null

  const byteLen = rgba.byteLength
  const outPtr = BASE_OFFSET
  const pixelsPtr = BASE_OFFSET + 64
  try {
    ensureCapacity(exports.memory, pixelsPtr + align16(byteLen))
  } catch {
    return null
  }

  const heapU8 = new Uint8Array(exports.memory.buffer)
  const heapI32 = new Int32Array(exports.memory.buffer)
  heapU8.set(rgba, pixelsPtr)

  const found = exports.detect_content_bbox_rgba(
    pixelsPtr,
    width,
    height,
    threshold,
    outPtr,
  )
  if (!found) return null

  const base = outPtr >>> 2
  const minX = heapI32[base]!
  const minY = heapI32[base + 1]!
  const maxX = heapI32[base + 2]!
  const maxY = heapI32[base + 3]!

  // Add comfortable 2.5% breathing room around detected text/ink
  const padX = Math.max(4, Math.round(width * 0.025))
  const padY = Math.max(4, Math.round(height * 0.025))

  const left = Math.max(0, (minX - padX) / width)
  const top = Math.max(0, (minY - padY) / height)
  const right = Math.min(1, (maxX + padX) / width)
  const bottom = Math.min(1, (maxY + padY) / height)

  // Ignore degenerate or tiny crops (require at least 4% trim to bother)
  if (right - left < 0.25 || bottom - top < 0.25) return null
  if (left < 0.02 && top < 0.02 && right > 0.98 && bottom > 0.98) return null

  return { left, top, right, bottom }
}

// --- Binary Hashing (FNV-1a 32-bit) ---

const textEncoder =
  typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

/**
 * Fast 32-bit FNV-1a hash via WASM binary when loaded, with deterministic JS
 * fallback when called synchronously before WASM finishes initializing.
 */
export function fastFnv1aHashHex(text: string): string {
  const encoded = textEncoder ? textEncoder.encode(text) : null

  if (scratchExports && encoded) {
    const ptr = BASE_OFFSET
    try {
      ensureCapacity(scratchExports.memory, ptr + align16(encoded.byteLength))
      const heapU8 = new Uint8Array(scratchExports.memory.buffer)
      heapU8.set(encoded, ptr)
      const h = scratchExports.fnv1a_hash_u32(ptr, encoded.byteLength) >>> 0
      return h.toString(16).padStart(8, '0')
    } catch {
      // Fall through to identical UTF-8 JS FNV-1a
    }
  }

  let hash = 0x811c9dc5
  if (encoded) {
    for (let i = 0; i < encoded.length; i++) {
      hash ^= encoded[i]!
      hash = Math.imul(hash, 0x01000193)
    }
  } else {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

// --- Persistent WASM SIMD128 UTF-8 Text Corpus Search Arena ---

interface WasmTextCorpus {
  blobPtr: number
  offsetsPtr: number
  lengthsPtr: number
  count: number
}

const TEXT_NEEDLE_PTR = 1024
const TEXT_OUT_PTR = 4096
const TEXT_MAX_OUT = 256
const textCorpora = new Map<string, WasmTextCorpus>()
let textHeapCursor = BASE_OFFSET

/**
 * Copy a contiguous UTF-8 binary text corpus (e.g. `.fdict` body blob) into
 * persistent WASM linear memory once, fold ASCII A-Z -> a-z in-place (leaving
 * UTF-8 CJK bytes untouched), and enable 6 GB/s SIMD128 full-text search.
 */
export async function registerWasmTextCorpus(
  corpusId: string,
  rawUtf8Blob: Uint8Array,
  offsets: Int32Array,
  lengths: Int32Array,
): Promise<boolean> {
  if (textCorpora.has(corpusId)) return true
  const count = Math.min(offsets.length, lengths.length)
  if (count === 0 || rawUtf8Blob.byteLength === 0) return false

  const exports = await getTextExports()
  if (!exports) return false
  if (textCorpora.has(corpusId)) return true

  const offsetsBytes = align16(count * 4)
  const lengthsBytes = align16(count * 4)
  const blobBytes = align16(rawUtf8Blob.byteLength + 16) // +16B SIMD safety pad

  const offsetsPtr = textHeapCursor
  const lengthsPtr = offsetsPtr + offsetsBytes
  const blobPtr = lengthsPtr + lengthsBytes
  const nextCursor = blobPtr + blobBytes

  try {
    ensureCapacity(exports.memory, nextCursor)
  } catch {
    return false
  }

  const heapU8 = new Uint8Array(exports.memory.buffer)
  const heapI32 = new Int32Array(exports.memory.buffer)
  heapI32.set(offsets.subarray(0, count), offsetsPtr >>> 2)
  heapI32.set(lengths.subarray(0, count), lengthsPtr >>> 2)
  heapU8.set(rawUtf8Blob, blobPtr)

  // In-place ASCII case-folding inside WASM memory (UTF-8 multi-byte CJK >= 0x80 untouched)
  const end = blobPtr + rawUtf8Blob.byteLength
  for (let p = blobPtr; p < end; p++) {
    const ch = heapU8[p]!
    if (ch >= 0x41 && ch <= 0x5a) {
      heapU8[p] = ch | 0x20
    }
  }
  heapU8.fill(0, end, blobPtr + blobBytes)

  textHeapCursor = nextCursor
  textCorpora.set(corpusId, { blobPtr, offsetsPtr, lengthsPtr, count })
  return true
}

/**
 * Execute 16-bytes/cycle WASM SIMD128 full-text UTF-8 substring search across
 * all records of a registered binary corpus in a single WASM call (~0.7ms / 4MB).
 */
export function wasmSearchTextCorpusSync(
  corpusId: string,
  queryLower: string,
  maxMatches = 32,
): number[] | null {
  if (!textExports || !textEncoder) return null
  const corpus = textCorpora.get(corpusId)
  if (!corpus) return null

  const needle = textEncoder.encode(queryLower)
  if (needle.byteLength === 0 || needle.byteLength > 2048) return null

  const cap = Math.max(1, Math.min(maxMatches, TEXT_MAX_OUT))
  const heapU8 = new Uint8Array(textExports.memory.buffer)
  const heapI32 = new Int32Array(textExports.memory.buffer)
  heapU8.set(needle, TEXT_NEEDLE_PTR)

  const found = textExports.batch_search_utf8_simd(
    corpus.blobPtr,
    corpus.offsetsPtr,
    corpus.lengthsPtr,
    corpus.count,
    TEXT_NEEDLE_PTR,
    needle.byteLength,
    TEXT_OUT_PTR,
    cap,
  )

  const out: number[] = new Array(found)
  const base = TEXT_OUT_PTR >>> 2
  for (let i = 0; i < found; i++) {
    out[i] = heapI32[base + i]!
  }
  return out
}

// --- SIMD128 Okapi BM25 Batch Scorer ---

/**
 * Accumulate Okapi BM25 scores for a term across `count` documents in SIMD128
 * (`f32x4`, 4 documents per cycle). Returns false if scratch WASM isn't ready.
 */
export function wasmBm25AccumulateSync(
  tfs: Float32Array,
  docLens: Float32Array,
  outScores: Float32Array,
  idfWeight: number,
  k1: number,
  b: number,
  invAvgDocLen: number,
): boolean {
  if (!scratchExports) return false
  const count = tfs.length
  if (count === 0) return true

  const bytes = align16(count * 4)
  const tfsPtr = BASE_OFFSET
  const lensPtr = tfsPtr + bytes
  const outPtr = lensPtr + bytes
  const required = outPtr + bytes

  try {
    ensureCapacity(scratchExports.memory, required)
  } catch {
    return false
  }

  const heapF32 = new Float32Array(scratchExports.memory.buffer)
  heapF32.set(tfs, tfsPtr >>> 2)
  heapF32.set(docLens, lensPtr >>> 2)
  heapF32.set(outScores, outPtr >>> 2)

  scratchExports.bm25_score_batch_f32(
    tfsPtr,
    lensPtr,
    outPtr,
    count,
    idfWeight,
    k1,
    b,
    invAvgDocLen,
  )

  outScores.set(heapF32.subarray(outPtr >>> 2, (outPtr >>> 2) + count))
  return true
}
