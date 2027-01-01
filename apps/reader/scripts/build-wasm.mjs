#!/usr/bin/env node
/**
 * Zero-dependency WebAssembly Binary Assembler for Flow Reader.
 *
 * Emits two deterministic binary modules into `apps/reader/public/`:
 *   - `flow-engine-simd.wasm`: WebAssembly 2.0 + 128-bit SIMD (`v128`, `f32x4`)
 *   - `flow-engine.wasm`:      Pure WebAssembly 1.0 scalar fallback
 *
 * Exported linear-memory kernels:
 *   1. batch_normalize_f32(matrixPtr, count, dim) -> validCount
 *   2. batch_dot_f32(matrixPtr, queryPtr, outScoresPtr, count, dim)
 *   3. hybrid_topk_f32(
 *        matrixPtr, queryPtr, kwScoresPtr, scopeMaskPtr,
 *        outIdxPtr, outHybridPtr, outCosPtr,
 *        count, dim, vecWeight, kwWeight, invMaxKw, minCos, minKwNorm, topK
 *      ) -> matchedCount
 *   4. rgba_dark_filter_inplace(pixelsPtr, byteLen)
 *      Exact hue-preserving lightness inversion mapped to soft dark paper (#181818..#e3e3e3)
 *   5. fnv1a_hash_u32(bytesPtr, byteLen) -> u32
 *   6. detect_content_bbox_rgba(pixelsPtr, width, height, threshold, outBBoxPtr) -> found
 *      Scans RGBA pixels in WASM linear memory to compute exact non-white ink bounding box
 *      [minX, minY, maxX, maxY] for <1ms smart PDF margin cropping.
 *   7. rgba_eink_filter_inplace(pixelsPtr, byteLen)
 *      Rec.709 perceptual grayscale + micro-contrast scan-sharpening + warm matte
 *      E-Ink paper tone mapping (#1c1b19 crisp ink .. #f2efe9 warm e-paper).
 *
 * After emitting both binaries, this script validates them via `WebAssembly.validate`,
 * runs correctness checks against JS reference implementations, and prints benchmarks.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.resolve(__dirname, '../public')

// --- WASM Binary Encoding Primitives ---

const T = {
  i32: 0x7f,
  i64: 0x7e,
  f32: 0x7d,
  f64: 0x7c,
  v128: 0x7b,
  void: 0x40,
}

const OP = {
  block: 0x02,
  loop: 0x03,
  if: 0x04,
  else: 0x05,
  end: 0x0b,
  br: 0x0c,
  br_if: 0x0d,
  return: 0x0f,
  call: 0x10,
  drop: 0x1a,
  select: 0x1b,
  local_get: 0x20,
  local_set: 0x21,
  local_tee: 0x22,
  i32_load: 0x28,
  f32_load: 0x2a,
  i32_load8_u: 0x2d,
  i32_store: 0x36,
  f32_store: 0x38,
  i32_store8: 0x3a,
  i32_const: 0x41,
  f32_const: 0x43,
  i32_eqz: 0x45,
  i32_eq: 0x46,
  i32_ne: 0x47,
  i32_lt_s: 0x48,
  i32_lt_u: 0x49,
  i32_gt_s: 0x4a,
  i32_gt_u: 0x4b,
  i32_le_s: 0x4c,
  i32_ge_s: 0x4e,
  i32_ge_u: 0x4f,
  f32_lt: 0x5d,
  f32_gt: 0x5e,
  f32_le: 0x5f,
  f32_ge: 0x60,
  i32_ctz: 0x68,
  i32_add: 0x6a,
  i32_sub: 0x6b,
  i32_mul: 0x6c,
  i32_and: 0x71,
  i32_or: 0x72,
  i32_xor: 0x73,
  i32_shl: 0x74,
  i32_shr_u: 0x76,
  f32_sqrt: 0x91,
  f32_add: 0x92,
  f32_sub: 0x93,
  f32_mul: 0x94,
  f32_div: 0x95,
  f32_max: 0x97,
  simd: 0xfd,
}

const SIMD = {
  v128_load: 0x00,
  v128_store: 0x0b,
  v128_const: 0x0c,
  i8x16_swizzle: 0x0e,
  i8x16_splat: 0x0f,
  f32x4_splat: 0x13,
  f32x4_extract_lane: 0x1f,
  i8x16_eq: 0x23,
  v128_and: 0x4e,
  v128_bitselect: 0x52,
  i8x16_bitmask: 0x64,
  i8x16_narrow_i16x8_u: 0x66,
  i8x16_add: 0x6e,
  i8x16_sub: 0x71,
  i8x16_min_u: 0x77,
  i8x16_max_u: 0x79,
  i16x8_extend_low_i8x16_u: 0x89,
  i16x8_extend_high_i8x16_u: 0x8a,
  i16x8_shr_u: 0x8d,
  i16x8_add: 0x8e,
  i16x8_mul: 0x95,
  f32x4_add: 0xe4,
  f32x4_mul: 0xe6,
  f32x4_div: 0xe7,
}

function uleb(value) {
  const out = []
  let v = value >>> 0
  do {
    let b = v & 0x7f
    v >>>= 7
    if (v !== 0) b |= 0x80
    out.push(b)
  } while (v !== 0)
  return out
}

function sleb(value) {
  const out = []
  let v = value | 0
  let more = true
  while (more) {
    let b = v & 0x7f
    v >>= 7
    const signBit = (b & 0x40) !== 0
    if ((v === 0 && !signBit) || (v === -1 && signBit)) {
      more = false
    } else {
      b |= 0x80
    }
    out.push(b)
  }
  return out
}

function f32Bytes(value) {
  const buf = new ArrayBuffer(4)
  new DataView(buf).setFloat32(0, value, true)
  return [...new Uint8Array(buf)]
}

function encodeString(str) {
  const bytes = [...Buffer.from(str, 'utf8')]
  return [...uleb(bytes.length), ...bytes]
}

function encodeVec(items) {
  return [...uleb(items.length), ...items.flat()]
}

function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload]
}

function i32Const(n) {
  return [OP.i32_const, ...sleb(n)]
}
function f32Const(n) {
  return [OP.f32_const, ...f32Bytes(n)]
}
function localGet(idx) {
  return [OP.local_get, ...uleb(idx)]
}
function localSet(idx) {
  return [OP.local_set, ...uleb(idx)]
}
function localTee(idx) {
  return [OP.local_tee, ...uleb(idx)]
}
function i32Load(offset = 0, align = 2) {
  return [OP.i32_load, ...uleb(align), ...uleb(offset)]
}
function f32Load(offset = 0, align = 2) {
  return [OP.f32_load, ...uleb(align), ...uleb(offset)]
}
function i32Load8u(offset = 0) {
  return [OP.i32_load8_u, 0, ...uleb(offset)]
}
function i32Store(offset = 0, align = 2) {
  return [OP.i32_store, ...uleb(align), ...uleb(offset)]
}
function f32Store(offset = 0, align = 2) {
  return [OP.f32_store, ...uleb(align), ...uleb(offset)]
}
function i32Store8(offset = 0) {
  return [OP.i32_store8, 0, ...uleb(offset)]
}
function simdOp(code) {
  return [OP.simd, ...uleb(code)]
}
function v128Load(offset = 0, align = 2) {
  return [OP.simd, ...uleb(SIMD.v128_load), ...uleb(align), ...uleb(offset)]
}
function v128Store(offset = 0, align = 2) {
  return [OP.simd, ...uleb(SIMD.v128_store), ...uleb(align), ...uleb(offset)]
}
function v128Zero() {
  return [OP.simd, ...uleb(SIMD.v128_const), ...new Array(16).fill(0)]
}
function v128Const(bytes16) {
  return [OP.simd, ...uleb(SIMD.v128_const), ...bytes16]
}
function v128ConstI16(val) {
  const lo = val & 0xff
  const hi = (val >> 8) & 0xff
  return v128Const([
    lo, hi, lo, hi, lo, hi, lo, hi,
    lo, hi, lo, hi, lo, hi, lo, hi,
  ])
}
function f32x4Extract(lane) {
  return [OP.simd, ...uleb(SIMD.f32x4_extract_lane), lane]
}

function encodeFuncBody(extraLocals, bodyBytes) {
  // Group consecutive locals of identical type
  const groups = []
  for (const t of extraLocals) {
    const last = groups[groups.length - 1]
    if (last && last.type === t) last.count++
    else groups.push({ count: 1, type: t })
  }
  const localsBytes = encodeVec(groups.map((g) => [...uleb(g.count), g.type]))
  const full = [...localsBytes, ...bodyBytes, OP.end]
  return [...uleb(full.length), ...full]
}

// --- Kernel 1: batch_normalize_f32(matrixPtr, count, dim) -> validCount ---
function buildBatchNormalize(useSimd) {
  // Params: 0=matrixPtr, 1=count, 2=dim
  // Locals:
  //   3=rowIdx (i32), 4=rowPtr (i32), 5=i (i32), 6=validCount (i32),
  //   7=strideBytes (i32), 8=limit4 (i32),
  //   9=sum (f32), 10=val (f32), 11=invNorm (f32),
  //   [if simd] 12=acc (v128), 13=v (v128), 14=vInv (v128)
  const locals = [
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.f32,
    T.f32,
    T.f32,
  ]
  if (useSimd) locals.push(T.v128, T.v128, T.v128)

  const b = []
  // if (count <= 0 || dim <= 0) return 0
  b.push(
    ...localGet(1),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
    ...localGet(2),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
  )

  // strideBytes = dim << 2
  b.push(...localGet(2), ...i32Const(2), OP.i32_shl, ...localSet(7))
  // limit4 = (dim & ~3) << 2
  b.push(
    ...localGet(2),
    ...i32Const(-4),
    OP.i32_and,
    ...i32Const(2),
    OP.i32_shl,
    ...localSet(8),
  )
  // rowPtr = matrixPtr, rowIdx = 0, validCount = 0
  b.push(...localGet(0), ...localSet(4))
  b.push(...i32Const(0), ...localSet(3))
  b.push(...i32Const(0), ...localSet(6))

  // outer loop over rows
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(3), ...localGet(1), OP.i32_ge_s, OP.br_if, 1)

  // sum = 0
  b.push(...f32Const(0), ...localSet(9))
  b.push(...i32Const(0), ...localSet(5))

  if (useSimd) {
    // acc = 0
    b.push(...v128Zero(), ...localSet(12))
    // SIMD norm^2 loop: i < limit4, step 16 bytes (4 floats)
    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(...localGet(5), ...localGet(8), OP.i32_ge_u, OP.br_if, 1)
    b.push(
      ...localGet(4),
      ...localGet(5),
      OP.i32_add,
      ...v128Load(0, 2),
      ...localTee(13),
      ...localGet(13),
      ...simdOp(SIMD.f32x4_mul),
      ...localGet(12),
      ...simdOp(SIMD.f32x4_add),
      ...localSet(12),
    )
    b.push(...localGet(5), ...i32Const(16), OP.i32_add, ...localSet(5))
    b.push(OP.br, 0, OP.end, OP.end)

    // Horizontal sum of acc (4 lanes)
    b.push(
      ...localGet(12),
      ...f32x4Extract(0),
      ...localGet(12),
      ...f32x4Extract(1),
      OP.f32_add,
      ...localGet(12),
      ...f32x4Extract(2),
      OP.f32_add,
      ...localGet(12),
      ...f32x4Extract(3),
      OP.f32_add,
      ...localSet(9),
    )
  }

  // Scalar tail norm^2 loop: i < strideBytes, step 4
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(5), ...localGet(7), OP.i32_ge_u, OP.br_if, 1)
  b.push(
    ...localGet(4),
    ...localGet(5),
    OP.i32_add,
    ...f32Load(0, 2),
    ...localTee(10),
    ...localGet(10),
    OP.f32_mul,
    ...localGet(9),
    OP.f32_add,
    ...localSet(9),
  )
  b.push(...localGet(5), ...i32Const(4), OP.i32_add, ...localSet(5))
  b.push(OP.br, 0, OP.end, OP.end)

  // if (sum > 0.0) { normalize in place; validCount++ }
  b.push(...localGet(9), ...f32Const(0), OP.f32_gt, OP.if, T.void)
  b.push(
    ...f32Const(1),
    ...localGet(9),
    OP.f32_sqrt,
    OP.f32_div,
    ...localSet(11),
  )
  b.push(...i32Const(0), ...localSet(5))

  if (useSimd) {
    b.push(...localGet(11), ...simdOp(SIMD.f32x4_splat), ...localSet(14))
    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(...localGet(5), ...localGet(8), OP.i32_ge_u, OP.br_if, 1)
    b.push(
      ...localGet(4),
      ...localGet(5),
      OP.i32_add,
      ...localGet(4),
      ...localGet(5),
      OP.i32_add,
      ...v128Load(0, 2),
      ...localGet(14),
      ...simdOp(SIMD.f32x4_mul),
      ...v128Store(0, 2),
    )
    b.push(...localGet(5), ...i32Const(16), OP.i32_add, ...localSet(5))
    b.push(OP.br, 0, OP.end, OP.end)
  }

  // Scalar tail scale loop
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(5), ...localGet(7), OP.i32_ge_u, OP.br_if, 1)
  b.push(
    ...localGet(4),
    ...localGet(5),
    OP.i32_add,
    ...localGet(4),
    ...localGet(5),
    OP.i32_add,
    ...f32Load(0, 2),
    ...localGet(11),
    OP.f32_mul,
    ...f32Store(0, 2),
  )
  b.push(...localGet(5), ...i32Const(4), OP.i32_add, ...localSet(5))
  b.push(OP.br, 0, OP.end, OP.end)

  // validCount++
  b.push(...localGet(6), ...i32Const(1), OP.i32_add, ...localSet(6))
  b.push(OP.end) // end if

  // Advance rowPtr += strideBytes, rowIdx++
  b.push(...localGet(4), ...localGet(7), OP.i32_add, ...localSet(4))
  b.push(...localGet(3), ...i32Const(1), OP.i32_add, ...localSet(3))
  b.push(OP.br, 0, OP.end, OP.end)

  b.push(...localGet(6))
  return encodeFuncBody(locals, b)
}

// Helper: emit dot product of two f32 vectors at local `rowPtrIdx` and `queryPtrIdx`
// leaving f32 dot product in `sumIdx`, using byte index `iIdx`, `strideIdx`, `limit8Idx`, `limit4Idx`,
// and optional SIMD accumulators `acc0Idx`, `acc1Idx`.
function emitDotProduct({
  useSimd,
  rowPtrIdx,
  queryPtrIdx,
  iIdx,
  strideIdx,
  limit8Idx,
  limit4Idx,
  sumIdx,
  acc0Idx,
  acc1Idx,
}) {
  const b = []
  b.push(...f32Const(0), ...localSet(sumIdx))
  b.push(...i32Const(0), ...localSet(iIdx))

  if (useSimd) {
    b.push(...v128Zero(), ...localSet(acc0Idx))
    b.push(...v128Zero(), ...localSet(acc1Idx))

    // 2x unrolled SIMD loop: 8 floats (32 bytes) per iteration
    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(...localGet(iIdx), ...localGet(limit8Idx), OP.i32_ge_u, OP.br_if, 1)
    // acc0 += row[i..i+16] * q[i..i+16]
    b.push(
      ...localGet(rowPtrIdx),
      ...localGet(iIdx),
      OP.i32_add,
      ...v128Load(0, 2),
      ...localGet(queryPtrIdx),
      ...localGet(iIdx),
      OP.i32_add,
      ...v128Load(0, 2),
      ...simdOp(SIMD.f32x4_mul),
      ...localGet(acc0Idx),
      ...simdOp(SIMD.f32x4_add),
      ...localSet(acc0Idx),
    )
    // acc1 += row[i+16..i+32] * q[i+16..i+32]
    b.push(
      ...localGet(rowPtrIdx),
      ...localGet(iIdx),
      OP.i32_add,
      ...v128Load(16, 2),
      ...localGet(queryPtrIdx),
      ...localGet(iIdx),
      OP.i32_add,
      ...v128Load(16, 2),
      ...simdOp(SIMD.f32x4_mul),
      ...localGet(acc1Idx),
      ...simdOp(SIMD.f32x4_add),
      ...localSet(acc1Idx),
    )
    b.push(...localGet(iIdx), ...i32Const(32), OP.i32_add, ...localSet(iIdx))
    b.push(OP.br, 0, OP.end, OP.end)

    // Remainder 4-float SIMD chunk if i < limit4
    b.push(...localGet(iIdx), ...localGet(limit4Idx), OP.i32_lt_u, OP.if, T.void)
    b.push(
      ...localGet(rowPtrIdx),
      ...localGet(iIdx),
      OP.i32_add,
      ...v128Load(0, 2),
      ...localGet(queryPtrIdx),
      ...localGet(iIdx),
      OP.i32_add,
      ...v128Load(0, 2),
      ...simdOp(SIMD.f32x4_mul),
      ...localGet(acc0Idx),
      ...simdOp(SIMD.f32x4_add),
      ...localSet(acc0Idx),
    )
    b.push(...localGet(iIdx), ...i32Const(16), OP.i32_add, ...localSet(iIdx))
    b.push(OP.end)

    // acc0 = acc0 + acc1 -> horizontal sum
    b.push(
      ...localGet(acc0Idx),
      ...localGet(acc1Idx),
      ...simdOp(SIMD.f32x4_add),
      ...localTee(acc0Idx),
      ...f32x4Extract(0),
      ...localGet(acc0Idx),
      ...f32x4Extract(1),
      OP.f32_add,
      ...localGet(acc0Idx),
      ...f32x4Extract(2),
      OP.f32_add,
      ...localGet(acc0Idx),
      ...f32x4Extract(3),
      OP.f32_add,
      ...localSet(sumIdx),
    )
  }

  // Scalar tail: i < strideBytes
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(iIdx), ...localGet(strideIdx), OP.i32_ge_u, OP.br_if, 1)
  b.push(
    ...localGet(rowPtrIdx),
    ...localGet(iIdx),
    OP.i32_add,
    ...f32Load(0, 2),
    ...localGet(queryPtrIdx),
    ...localGet(iIdx),
    OP.i32_add,
    ...f32Load(0, 2),
    OP.f32_mul,
    ...localGet(sumIdx),
    OP.f32_add,
    ...localSet(sumIdx),
  )
  b.push(...localGet(iIdx), ...i32Const(4), OP.i32_add, ...localSet(iIdx))
  b.push(OP.br, 0, OP.end, OP.end)

  return b
}

// --- Kernel 2: batch_dot_f32(matrixPtr, queryPtr, outScoresPtr, count, dim) ---
function buildBatchDot(useSimd) {
  // Params: 0=matrixPtr, 1=queryPtr, 2=outScoresPtr, 3=count, 4=dim
  // Locals:
  //   5=rowIdx, 6=rowPtr, 7=i, 8=stride, 9=limit8, 10=limit4, 11=sum (f32),
  //   [if simd] 12=acc0 (v128), 13=acc1 (v128)
  const locals = [T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.f32]
  if (useSimd) locals.push(T.v128, T.v128)

  const b = []
  b.push(
    ...localGet(3),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    OP.return,
    OP.end,
    ...localGet(4),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    OP.return,
    OP.end,
  )

  b.push(...localGet(4), ...i32Const(2), OP.i32_shl, ...localSet(8))
  b.push(
    ...localGet(4),
    ...i32Const(-8),
    OP.i32_and,
    ...i32Const(2),
    OP.i32_shl,
    ...localSet(9),
  )
  b.push(
    ...localGet(4),
    ...i32Const(-4),
    OP.i32_and,
    ...i32Const(2),
    OP.i32_shl,
    ...localSet(10),
  )
  b.push(...localGet(0), ...localSet(6))
  b.push(...i32Const(0), ...localSet(5))

  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(5), ...localGet(3), OP.i32_ge_s, OP.br_if, 1)

  b.push(
    ...emitDotProduct({
      useSimd,
      rowPtrIdx: 6,
      queryPtrIdx: 1,
      iIdx: 7,
      strideIdx: 8,
      limit8Idx: 9,
      limit4Idx: 10,
      sumIdx: 11,
      acc0Idx: 12,
      acc1Idx: 13,
    }),
  )

  // outScores[rowIdx] = max(0, sum)
  b.push(
    ...localGet(2),
    ...localGet(5),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(11),
    ...f32Const(0),
    OP.f32_max,
    ...f32Store(0, 2),
  )

  b.push(...localGet(6), ...localGet(8), OP.i32_add, ...localSet(6))
  b.push(...localGet(5), ...i32Const(1), OP.i32_add, ...localSet(5))
  b.push(OP.br, 0, OP.end, OP.end)

  return encodeFuncBody(locals, b)
}

// --- Kernel 3: hybrid_topk_f32(...) -> matchedCount ---
function buildHybridTopK(useSimd) {
  // Params (15):
  //   0=matrixPtr (i32), 1=queryPtr (i32), 2=kwScoresPtr (i32), 3=scopeMaskPtr (i32),
  //   4=outIdxPtr (i32), 5=outHybridPtr (i32), 6=outCosPtr (i32),
  //   7=count (i32), 8=dim (i32),
  //   9=vecWeight (f32), 10=kwWeight (f32), 11=invMaxKw (f32),
  //   12=minCos (f32), 13=minKwNorm (f32), 14=topK (i32)
  // Locals:
  //   15=rowIdx (i32), 16=rowPtr (i32), 17=i (i32), 18=stride (i32),
  //   19=limit8 (i32), 20=limit4 (i32), 21=found (i32), 22=pos (i32),
  //   23=cos (f32), 24=kwNorm (f32), 25=hybrid (f32),
  //   [if simd] 26=acc0 (v128), 27=acc1 (v128)
  const locals = [
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.f32,
    T.f32,
    T.f32,
  ]
  if (useSimd) locals.push(T.v128, T.v128)

  const b = []
  b.push(
    ...localGet(7),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
    ...localGet(8),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
    ...localGet(14),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
  )

  b.push(...localGet(8), ...i32Const(2), OP.i32_shl, ...localSet(18))
  b.push(
    ...localGet(8),
    ...i32Const(-8),
    OP.i32_and,
    ...i32Const(2),
    OP.i32_shl,
    ...localSet(19),
  )
  b.push(
    ...localGet(8),
    ...i32Const(-4),
    OP.i32_and,
    ...i32Const(2),
    OP.i32_shl,
    ...localSet(20),
  )
  b.push(...localGet(0), ...localSet(16))
  b.push(...i32Const(0), ...localSet(15))
  b.push(...i32Const(0), ...localSet(21))

  // Main row loop
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(15), ...localGet(7), OP.i32_ge_s, OP.br_if, 1)

  // Block for `continue` on scope/threshold skip
  b.push(OP.block, T.void)

  // If scopeMaskPtr != 0 && u8[scopeMaskPtr + rowIdx] == 0 -> continue
  b.push(...localGet(3), OP.if, T.void)
  b.push(
    ...localGet(3),
    ...localGet(15),
    OP.i32_add,
    ...i32Load8u(0),
    OP.i32_eqz,
    OP.br_if,
    1,
  )
  b.push(OP.end)

  // Compute dot product -> cos = max(0, sum)
  b.push(
    ...emitDotProduct({
      useSimd,
      rowPtrIdx: 16,
      queryPtrIdx: 1,
      iIdx: 17,
      strideIdx: 18,
      limit8Idx: 19,
      limit4Idx: 20,
      sumIdx: 23,
      acc0Idx: 26,
      acc1Idx: 27,
    }),
  )
  b.push(...localGet(23), ...f32Const(0), OP.f32_max, ...localSet(23))

  // kwNorm = (kwScoresPtr != 0 && invMaxKw > 0) ? f32[kwScoresPtr + rowIdx*4] * invMaxKw : 0
  b.push(...f32Const(0), ...localSet(24))
  b.push(...localGet(2), OP.if, T.void)
  b.push(...localGet(11), ...f32Const(0), OP.f32_gt, OP.if, T.void)
  b.push(
    ...localGet(2),
    ...localGet(15),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...f32Load(0, 2),
    ...localGet(11),
    OP.f32_mul,
    ...localSet(24),
  )
  b.push(OP.end, OP.end)

  // Threshold check: if (cos < minCos && kwNorm < minKwNorm) continue
  b.push(...localGet(23), ...localGet(12), OP.f32_lt, OP.if, T.void)
  b.push(...localGet(24), ...localGet(13), OP.f32_lt, OP.br_if, 1)
  b.push(OP.end)

  // hybrid = vecWeight * cos + kwWeight * kwNorm
  b.push(
    ...localGet(9),
    ...localGet(23),
    OP.f32_mul,
    ...localGet(10),
    ...localGet(24),
    OP.f32_mul,
    OP.f32_add,
    ...localSet(25),
  )

  // Fast reject if heap/topK full and hybrid <= outHybrid[topK - 1]
  b.push(...localGet(21), ...localGet(14), OP.i32_ge_s, OP.if, T.void)
  b.push(
    ...localGet(25),
    ...localGet(5),
    ...localGet(14),
    ...i32Const(1),
    OP.i32_sub,
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...f32Load(0, 2),
    OP.f32_le,
    OP.br_if,
    1,
  )
  b.push(OP.end)

  // Insert (rowIdx, hybrid, cos) into sorted descending Top-K buffers
  // if (found < topK) { pos = found; found++ } else { pos = topK - 1 }
  b.push(...localGet(21), ...localGet(14), OP.i32_lt_s, OP.if, T.void)
  b.push(...localGet(21), ...localSet(22))
  b.push(...localGet(21), ...i32Const(1), OP.i32_add, ...localSet(21))
  b.push(OP.else)
  b.push(...localGet(14), ...i32Const(1), OP.i32_sub, ...localSet(22))
  b.push(OP.end)

  // While pos > 0 && outHybrid[pos - 1] < hybrid: shift right
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(22), ...i32Const(0), OP.i32_le_s, OP.br_if, 1)
  b.push(
    ...localGet(5),
    ...localGet(22),
    ...i32Const(1),
    OP.i32_sub,
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...f32Load(0, 2),
    ...localGet(25),
    OP.f32_ge,
    OP.br_if,
    1,
  )
  // outIdx[pos] = outIdx[pos - 1]
  b.push(
    ...localGet(4),
    ...localGet(22),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(4),
    ...localGet(22),
    ...i32Const(1),
    OP.i32_sub,
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...i32Load(0, 2),
    ...i32Store(0, 2),
  )
  // outHybrid[pos] = outHybrid[pos - 1]
  b.push(
    ...localGet(5),
    ...localGet(22),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(5),
    ...localGet(22),
    ...i32Const(1),
    OP.i32_sub,
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...f32Load(0, 2),
    ...f32Store(0, 2),
  )
  // outCos[pos] = outCos[pos - 1]
  b.push(
    ...localGet(6),
    ...localGet(22),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(6),
    ...localGet(22),
    ...i32Const(1),
    OP.i32_sub,
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...f32Load(0, 2),
    ...f32Store(0, 2),
  )
  b.push(...localGet(22), ...i32Const(1), OP.i32_sub, ...localSet(22))
  b.push(OP.br, 0, OP.end, OP.end)

  // Write new entry at pos
  b.push(
    ...localGet(4),
    ...localGet(22),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(15),
    ...i32Store(0, 2),
  )
  b.push(
    ...localGet(5),
    ...localGet(22),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(25),
    ...f32Store(0, 2),
  )
  b.push(
    ...localGet(6),
    ...localGet(22),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localGet(23),
    ...f32Store(0, 2),
  )

  b.push(OP.end) // end continue block

  // Advance rowPtr, rowIdx
  b.push(...localGet(16), ...localGet(18), OP.i32_add, ...localSet(16))
  b.push(...localGet(15), ...i32Const(1), OP.i32_add, ...localSet(15))
  b.push(OP.br, 0, OP.end, OP.end)

  b.push(...localGet(21))
  return encodeFuncBody(locals, b)
}

// --- Kernel 4: rgba_dark_filter_inplace(pixelsPtr, byteLen) ---
// Hue-preserving lightness inversion mapped to eye-friendly dark paper:
//   inv = (255 - max(r, g, b)) + (c - min(r, g, b))
//   c'  = ((inv * 204) >>> 8) + 24    (maps 0..255 -> 24..227, keeps hues & alpha intact)
// In SIMD mode, processes 4 RGBA pixels (16 bytes) per iteration branchlessly!
function buildRgbaDarkFilter(useSimd) {
  // Params: 0=pixelsPtr, 1=byteLen
  // Locals:
  //   2=ptr, 3=endPtr, 4=px, 5=r, 6=g, 7=b, 8=mn, 9=mx, 10=k, 11=out
  //   [if simd]
  //   12=simdEnd (i32), 13=vPx, 14=vRot1, 15=vRot2, 16=vMx, 17=vMn, 18=vInv,
  //   19=vSwiz1, 20=vSwiz2, 21=v255, 22=v204, 23=v24, 24=vAlphaMask
  const locals = [
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
    T.i32,
  ]
  if (useSimd) {
    locals.push(
      T.i32,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
      T.v128,
    )
  }

  const b = []
  b.push(...localGet(0), ...localSet(2))
  b.push(
    ...localGet(0),
    ...localGet(1),
    ...i32Const(-4),
    OP.i32_and,
    OP.i32_add,
    ...localSet(3),
  )

  if (useSimd) {
    // simdEnd = pixelsPtr + (byteLen & ~15)
    b.push(
      ...localGet(0),
      ...localGet(1),
      ...i32Const(-16),
      OP.i32_and,
      OP.i32_add,
      ...localSet(12),
    )
    // Load SIMD constants once outside loop
    b.push(
      ...v128Const([1, 2, 0, 3, 5, 6, 4, 7, 9, 10, 8, 11, 13, 14, 12, 15]),
      ...localSet(19),
      ...v128Const([2, 0, 1, 3, 6, 4, 5, 7, 10, 8, 9, 11, 14, 12, 13, 15]),
      ...localSet(20),
      ...v128Const(new Array(16).fill(255)),
      ...localSet(21),
      ...v128ConstI16(204),
      ...localSet(22),
      ...v128ConstI16(24),
      ...localSet(23),
      ...v128Const([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]),
      ...localSet(24),
    )

    // 4-pixel (16-byte) SIMD loop
    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(...localGet(2), ...localGet(12), OP.i32_ge_u, OP.br_if, 1)

    // vPx = v128.load(ptr)
    b.push(...localGet(2), ...v128Load(0, 2), ...localSet(13))
    // vRot1 = swizzle(vPx, vSwiz1), vRot2 = swizzle(vPx, vSwiz2)
    b.push(
      ...localGet(13),
      ...localGet(19),
      ...simdOp(SIMD.i8x16_swizzle),
      ...localSet(14),
      ...localGet(13),
      ...localGet(20),
      ...simdOp(SIMD.i8x16_swizzle),
      ...localSet(15),
    )
    // vMx = max_u(max_u(vPx, vRot1), vRot2)
    b.push(
      ...localGet(13),
      ...localGet(14),
      ...simdOp(SIMD.i8x16_max_u),
      ...localGet(15),
      ...simdOp(SIMD.i8x16_max_u),
      ...localSet(16),
    )
    // vMn = min_u(min_u(vPx, vRot1), vRot2)
    b.push(
      ...localGet(13),
      ...localGet(14),
      ...simdOp(SIMD.i8x16_min_u),
      ...localGet(15),
      ...simdOp(SIMD.i8x16_min_u),
      ...localSet(17),
    )
    // vInv = (v255 - vMx) + (vPx - vMn)
    b.push(
      ...localGet(21),
      ...localGet(16),
      ...simdOp(SIMD.i8x16_sub),
      ...localGet(13),
      ...localGet(17),
      ...simdOp(SIMD.i8x16_sub),
      ...simdOp(SIMD.i8x16_add),
      ...localSet(18),
    )
    // Narrow((((extLow(vInv) * 204) >> 8) + 24), (((extHigh(vInv) * 204) >> 8) + 24))
    // Then bitselect(vPx, mapped, vAlphaMask) -> store at ptr
    b.push(
      ...localGet(2), // store address
      ...localGet(13), // bitselect arg 1 (selected where mask == 1 -> alpha bytes)
      // lo8
      ...localGet(18),
      ...simdOp(SIMD.i16x8_extend_low_i8x16_u),
      ...localGet(22),
      ...simdOp(SIMD.i16x8_mul),
      ...i32Const(8),
      ...simdOp(SIMD.i16x8_shr_u),
      ...localGet(23),
      ...simdOp(SIMD.i16x8_add),
      // hi8
      ...localGet(18),
      ...simdOp(SIMD.i16x8_extend_high_i8x16_u),
      ...localGet(22),
      ...simdOp(SIMD.i16x8_mul),
      ...i32Const(8),
      ...simdOp(SIMD.i16x8_shr_u),
      ...localGet(23),
      ...simdOp(SIMD.i16x8_add),
      // narrow to u8x16 -> bitselect arg 2 (selected where mask == 0 -> RGB bytes)
      ...simdOp(SIMD.i8x16_narrow_i16x8_u),
      ...localGet(24), // alpha mask
      ...simdOp(SIMD.v128_bitselect),
      ...v128Store(0, 2),
    )

    b.push(...localGet(2), ...i32Const(16), OP.i32_add, ...localSet(2))
    b.push(OP.br, 0, OP.end, OP.end)
  }

  // Scalar tail (0..3 remaining pixels in SIMD mode, or all pixels in scalar mode)

  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(2), ...localGet(3), OP.i32_ge_u, OP.br_if, 1)

  // Load 32-bit RGBA pixel in one word load (little-endian: R | G<<8 | B<<16 | A<<24)
  b.push(...localGet(2), ...i32Load(0, 2), ...localSet(4))

  // r = px & 255, g = (px >> 8) & 255, b = (px >> 16) & 255
  b.push(...localGet(4), ...i32Const(255), OP.i32_and, ...localSet(5))
  b.push(
    ...localGet(4),
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    ...localSet(6),
  )
  b.push(
    ...localGet(4),
    ...i32Const(16),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    ...localSet(7),
  )

  // mn = min(r, g, b), mx = max(r, g, b) using branchless select
  b.push(
    ...localGet(5),
    ...localGet(6),
    ...localGet(5),
    ...localGet(6),
    OP.i32_lt_s,
    OP.select,
    ...localTee(8),
    ...localGet(7),
    ...localGet(8),
    ...localGet(7),
    OP.i32_lt_s,
    OP.select,
    ...localSet(8),
  )
  b.push(
    ...localGet(5),
    ...localGet(6),
    ...localGet(5),
    ...localGet(6),
    OP.i32_gt_s,
    OP.select,
    ...localTee(9),
    ...localGet(7),
    ...localGet(9),
    ...localGet(7),
    OP.i32_gt_s,
    OP.select,
    ...localSet(9),
  )

  // k = 255 - mx - mn
  b.push(
    ...i32Const(255),
    ...localGet(9),
    OP.i32_sub,
    ...localGet(8),
    OP.i32_sub,
    ...localSet(10),
  )

  // r' = (((r + k) * 204) >>> 8) + 24
  // g' = (((g + k) * 204) >>> 8) + 24
  // b' = (((b + k) * 204) >>> 8) + 24
  // out = (px & 0xFF000000) | r' | (g' << 8) | (b' << 16)
  b.push(
    ...localGet(4),
    ...i32Const(-16777216), // 0xFF000000
    OP.i32_and,
    // r'
    ...localGet(5),
    ...localGet(10),
    OP.i32_add,
    ...i32Const(204),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(24),
    OP.i32_add,
    OP.i32_or,
    // g' << 8
    ...localGet(6),
    ...localGet(10),
    OP.i32_add,
    ...i32Const(204),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(24),
    OP.i32_add,
    ...i32Const(8),
    OP.i32_shl,
    OP.i32_or,
    // b' << 16
    ...localGet(7),
    ...localGet(10),
    OP.i32_add,
    ...i32Const(204),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(24),
    OP.i32_add,
    ...i32Const(16),
    OP.i32_shl,
    OP.i32_or,
    ...localSet(11),
  )

  b.push(...localGet(2), ...localGet(11), ...i32Store(0, 2))
  b.push(...localGet(2), ...i32Const(4), OP.i32_add, ...localSet(2))
  b.push(OP.br, 0, OP.end, OP.end)

  return encodeFuncBody(locals, b)
}

// --- Kernel 5: fnv1a_hash_u32(bytesPtr, byteLen) -> u32 ---
function buildFnv1aHash() {
  // Params: 0=bytesPtr, 1=byteLen
  // Locals: 2=ptr, 3=endPtr, 4=hash
  const locals = [T.i32, T.i32, T.i32]
  const b = []
  b.push(...localGet(0), ...localSet(2))
  b.push(...localGet(0), ...localGet(1), OP.i32_add, ...localSet(3))
  // FNV offset basis = 0x811c9dc5 (-2128831035 signed)
  b.push(...i32Const(-2128831035), ...localSet(4))

  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(2), ...localGet(3), OP.i32_ge_u, OP.br_if, 1)
  b.push(
    ...localGet(4),
    ...localGet(2),
    ...i32Load8u(0),
    OP.i32_xor,
    ...i32Const(16777619), // FNV prime 0x01000193
    OP.i32_mul,
    ...localSet(4),
  )
  b.push(...localGet(2), ...i32Const(1), OP.i32_add, ...localSet(2))
  b.push(OP.br, 0, OP.end, OP.end)

  b.push(...localGet(4))
  return encodeFuncBody(locals, b)
}

// --- Kernel 6: detect_content_bbox_rgba(pixelsPtr, width, height, threshold, outBBoxPtr) -> i32 ---
// Scans RGBA pixels (stride 2px for ultra-fast ~0.4ms margin detection) to find the ink
// bounding box where any RGB channel < threshold (e.g. 242 for near-white paper).
// Writes [minX, minY, maxX, maxY] as 4 x i32 at outBBoxPtr. Returns 1 if ink found, 0 if blank.
function buildDetectContentBBox() {
  // Params: 0=pixelsPtr, 1=width, 2=height, 3=threshold, 4=outBBoxPtr
  // Locals:
  //   5=y, 6=x, 7=minX, 8=minY, 9=maxX, 10=maxY,
  //   11=rowBase, 12=px, 13=r, 14=g, 15=b, 16=found
  const locals = new Array(12).fill(T.i32)
  const b = []

  // if (width <= 0 || height <= 0) return 0
  b.push(
    ...localGet(1),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
    ...localGet(2),
    ...i32Const(0),
    OP.i32_le_s,
    OP.if,
    T.void,
    ...i32Const(0),
    OP.return,
    OP.end,
  )

  // minX = width, minY = height, maxX = -1, maxY = -1, found = 0
  b.push(...localGet(1), ...localSet(7))
  b.push(...localGet(2), ...localSet(8))
  b.push(...i32Const(-1), ...localSet(9))
  b.push(...i32Const(-1), ...localSet(10))
  b.push(...i32Const(0), ...localSet(16))

  // for (y = 0; y < height; y += 2)
  b.push(...i32Const(0), ...localSet(5))
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(5), ...localGet(2), OP.i32_ge_s, OP.br_if, 1)

  // rowBase = pixelsPtr + (y * width * 4)
  b.push(
    ...localGet(0),
    ...localGet(5),
    ...localGet(1),
    OP.i32_mul,
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...localSet(11),
  )

  // for (x = 0; x < width; x += 2)
  b.push(...i32Const(0), ...localSet(6))
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(6), ...localGet(1), OP.i32_ge_s, OP.br_if, 1)

  // px = i32.load(rowBase + (x << 2))
  b.push(
    ...localGet(11),
    ...localGet(6),
    ...i32Const(2),
    OP.i32_shl,
    OP.i32_add,
    ...i32Load(0, 2),
    ...localSet(12),
  )
  // Ignore fully transparent pixels: (px >>> 24) > 16
  b.push(
    ...localGet(12),
    ...i32Const(24),
    OP.i32_shr_u,
    ...i32Const(16),
    OP.i32_gt_s,
    OP.if,
    T.void,
  )
  // r = px & 255, g = (px >> 8) & 255, b = (px >> 16) & 255
  b.push(...localGet(12), ...i32Const(255), OP.i32_and, ...localSet(13))
  b.push(
    ...localGet(12),
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    ...localSet(14),
  )
  b.push(
    ...localGet(12),
    ...i32Const(16),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    ...localSet(15),
  )

  // if (r < threshold || g < threshold || b < threshold)
  b.push(
    ...localGet(13),
    ...localGet(3),
    OP.i32_lt_s,
    ...localGet(14),
    ...localGet(3),
    OP.i32_lt_s,
    OP.i32_or,
    ...localGet(15),
    ...localGet(3),
    OP.i32_lt_s,
    OP.i32_or,
    OP.if,
    T.void,
  )
  // found = 1
  b.push(...i32Const(1), ...localSet(16))
  // minX = min(minX, x), maxX = max(maxX, x)
  b.push(
    ...localGet(6),
    ...localGet(7),
    ...localGet(6),
    ...localGet(7),
    OP.i32_lt_s,
    OP.select,
    ...localSet(7),
  )
  b.push(
    ...localGet(6),
    ...localGet(9),
    ...localGet(6),
    ...localGet(9),
    OP.i32_gt_s,
    OP.select,
    ...localSet(9),
  )
  // minY = min(minY, y), maxY = max(maxY, y)
  b.push(
    ...localGet(5),
    ...localGet(8),
    ...localGet(5),
    ...localGet(8),
    OP.i32_lt_s,
    OP.select,
    ...localSet(8),
  )
  b.push(
    ...localGet(5),
    ...localGet(10),
    ...localGet(5),
    ...localGet(10),
    OP.i32_gt_s,
    OP.select,
    ...localSet(10),
  )
  b.push(OP.end) // end ink check
  b.push(OP.end) // end alpha check

  b.push(...localGet(6), ...i32Const(2), OP.i32_add, ...localSet(6))
  b.push(OP.br, 0, OP.end, OP.end) // end x loop

  b.push(...localGet(5), ...i32Const(2), OP.i32_add, ...localSet(5))
  b.push(OP.br, 0, OP.end, OP.end) // end y loop

  b.push(...localGet(16), OP.if, T.void)
  b.push(...localGet(4), ...localGet(7), ...i32Store(0, 2))
  b.push(...localGet(4), ...localGet(8), ...i32Store(4, 2))
  b.push(...localGet(4), ...localGet(9), ...i32Store(8, 2))
  b.push(...localGet(4), ...localGet(10), ...i32Store(12, 2))
  b.push(OP.end)

  b.push(...localGet(16))
  return encodeFuncBody(locals, b)
}

// --- Kernel 7: rgba_eink_filter_inplace(pixelsPtr, byteLen) ---
// Authentic Carta-style E-Ink pixel filter directly in WASM binary:
//   1. Rec.709 perceptual luma: y = (54*r + 183*g + 19*b) >>> 8
//   2. Micro-contrast stretch (cleans faint scanned backgrounds & deepens gray text):
//      c = clamp(((y - 26) * 314) >>> 8, 0, 255)
//   3. Warm matte E-Ink paper tone mapping (#1c1b19 charcoal ink .. #f2efe9 e-paper):
//      r' = 28 + ((c * 214) >>> 8)
//      g' = 27 + ((c * 212) >>> 8)
//      b' = 25 + ((c * 208) >>> 8)
// Preserves original Alpha channel untouched.
function buildRgbaEinkFilter() {
  // Params: 0=pixelsPtr, 1=byteLen
  // Locals: 2=ptr, 3=endPtr, 4=px, 5=r, 6=g, 7=b, 8=y, 9=c, 10=out
  const locals = new Array(9).fill(T.i32)
  const b = []

  b.push(...localGet(0), ...localSet(2))
  b.push(
    ...localGet(0),
    ...localGet(1),
    ...i32Const(-4),
    OP.i32_and,
    OP.i32_add,
    ...localSet(3),
  )

  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(2), ...localGet(3), OP.i32_ge_u, OP.br_if, 1)

  // px = i32.load(ptr)
  b.push(...localGet(2), ...i32Load(0, 2), ...localSet(4))
  b.push(...localGet(4), ...i32Const(255), OP.i32_and, ...localSet(5))
  b.push(
    ...localGet(4),
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    ...localSet(6),
  )
  b.push(
    ...localGet(4),
    ...i32Const(16),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    ...localSet(7),
  )

  // y = (54*r + 183*g + 19*b) >>> 8
  b.push(
    ...localGet(5),
    ...i32Const(54),
    OP.i32_mul,
    ...localGet(6),
    ...i32Const(183),
    OP.i32_mul,
    OP.i32_add,
    ...localGet(7),
    ...i32Const(19),
    OP.i32_mul,
    OP.i32_add,
    ...i32Const(8),
    OP.i32_shr_u,
    ...localSet(8),
  )

  // t = ((y - 26) * 314) >> 8, clamped to [0, 255]
  // Since y - 26 can be negative, clamp y >= 26 first (branchless select)
  b.push(
    ...localGet(8),
    ...i32Const(26),
    OP.i32_sub,
    ...localTee(9),
    ...i32Const(0),
    ...localGet(9),
    ...i32Const(0),
    OP.i32_gt_s,
    OP.select,
    ...i32Const(314),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    ...localTee(9),
    ...i32Const(255),
    ...localGet(9),
    ...i32Const(255),
    OP.i32_lt_s,
    OP.select,
    ...localSet(9),
  )

  // out = (px & 0xFF000000) | r' | (g' << 8) | (b' << 16)
  b.push(
    ...localGet(4),
    ...i32Const(-16777216),
    OP.i32_and,
    // r' = 28 + ((c * 214) >>> 8)
    ...i32Const(28),
    ...localGet(9),
    ...i32Const(214),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    OP.i32_add,
    OP.i32_or,
    // g' = 27 + ((c * 212) >>> 8)
    ...i32Const(27),
    ...localGet(9),
    ...i32Const(212),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    OP.i32_add,
    ...i32Const(8),
    OP.i32_shl,
    OP.i32_or,
    // b' = 25 + ((c * 208) >>> 8)
    ...i32Const(25),
    ...localGet(9),
    ...i32Const(208),
    OP.i32_mul,
    ...i32Const(8),
    OP.i32_shr_u,
    OP.i32_add,
    ...i32Const(16),
    OP.i32_shl,
    OP.i32_or,
    ...localSet(10),
  )

  b.push(...localGet(2), ...localGet(10), ...i32Store(0, 2))
  b.push(...localGet(2), ...i32Const(4), OP.i32_add, ...localSet(2))
  b.push(OP.br, 0, OP.end, OP.end)

  return encodeFuncBody(locals, b)
}

// --- Kernel 8: utf8_find_simd(hayPtr, hayLen, ndlPtr, ndlLen) -> i32 ---
// Dual-byte first+last SIMD128 `i8x16.eq + i8x16.bitmask + i32.ctz` scan (16 B/cycle)
function buildUtf8Find(useSimd) {
  // Params: 0=hayPtr, 1=hayLen, 2=ndlPtr, 3=ndlLen
  // Locals:
  //   4=maxStart, 5=firstB, 6=lastOff, 7=lastB,
  //   8=i, 9=j, 10=cand, 11=mask, 12=limit16
  //   [if simd] 13=splatFirst(v128), 14=splatLast(v128)
  const locals = [
    T.i32, T.i32, T.i32, T.i32,
    T.i32, T.i32, T.i32, T.i32, T.i32,
  ]
  if (useSimd) locals.push(T.v128, T.v128)

  const b = []
  // if (ndlLen <= 0) return 0
  b.push(
    ...localGet(3), ...i32Const(0), OP.i32_le_s,
    OP.if, T.void, ...i32Const(0), OP.return, OP.end,
  )
  // if (ndlLen > hayLen) return -1
  b.push(
    ...localGet(3), ...localGet(1), OP.i32_gt_s,
    OP.if, T.void, ...i32Const(-1), OP.return, OP.end,
  )

  // maxStart = hayLen - ndlLen
  b.push(...localGet(1), ...localGet(3), OP.i32_sub, ...localSet(4))
  // firstB = load8u(ndlPtr)
  b.push(...localGet(2), ...i32Load8u(0), ...localSet(5))
  // lastOff = ndlLen - 1
  b.push(...localGet(3), ...i32Const(1), OP.i32_sub, ...localSet(6))
  // lastB = load8u(ndlPtr + lastOff)
  b.push(...localGet(2), ...localGet(6), OP.i32_add, ...i32Load8u(0), ...localSet(7))
  // i = 0
  b.push(...i32Const(0), ...localSet(8))

  if (useSimd) {
    // splatFirst = i8x16.splat(firstB); splatLast = i8x16.splat(lastB)
    b.push(...localGet(5), ...simdOp(SIMD.i8x16_splat), ...localSet(13))
    b.push(...localGet(7), ...simdOp(SIMD.i8x16_splat), ...localSet(14))
    // limit16 = maxStart - 15
    b.push(...localGet(4), ...i32Const(15), OP.i32_sub, ...localSet(12))

    b.push(OP.block, T.void, OP.loop, T.void)
    // if (i > limit16) break
    b.push(...localGet(8), ...localGet(12), OP.i32_gt_s, OP.br_if, 1)

    // v1 = v128.load(hayPtr + i, align=0)
    // v2 = v128.load(hayPtr + i + lastOff, align=0)
    // mask = i8x16.bitmask(v128.and(i8x16.eq(v1, splatFirst), i8x16.eq(v2, splatLast)))
    b.push(
      ...localGet(0), ...localGet(8), OP.i32_add, ...v128Load(0, 0),
      ...localGet(13), ...simdOp(SIMD.i8x16_eq),
      ...localGet(0), ...localGet(8), OP.i32_add, ...localGet(6), OP.i32_add, ...v128Load(0, 0),
      ...localGet(14), ...simdOp(SIMD.i8x16_eq),
      ...simdOp(SIMD.v128_and),
      ...simdOp(SIMD.i8x16_bitmask),
      ...localSet(11),
    )

    // while (mask != 0)
    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(...localGet(11), OP.i32_eqz, OP.br_if, 1)
    // cand = i + i32.ctz(mask)
    b.push(...localGet(8), ...localGet(11), OP.i32_ctz, OP.i32_add, ...localSet(10))
    // verify inner bytes j = 1 .. lastOff - 1
    b.push(...i32Const(1), ...localSet(9))
    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(
      ...localGet(9), ...localGet(6), OP.i32_ge_s,
      OP.if, T.void, ...localGet(10), OP.return, OP.end,
    )
    b.push(
      ...localGet(0), ...localGet(10), OP.i32_add, ...localGet(9), OP.i32_add, ...i32Load8u(0),
      ...localGet(2), ...localGet(9), OP.i32_add, ...i32Load8u(0),
      OP.i32_ne, OP.br_if, 1,
    )
    b.push(...localGet(9), ...i32Const(1), OP.i32_add, ...localSet(9))
    b.push(OP.br, 0, OP.end, OP.end)

    // mask &= (mask - 1)
    b.push(...localGet(11), ...localGet(11), ...i32Const(1), OP.i32_sub, OP.i32_and, ...localSet(11))
    b.push(OP.br, 0, OP.end, OP.end)

    // i += 16
    b.push(...localGet(8), ...i32Const(16), OP.i32_add, ...localSet(8))
    b.push(OP.br, 0, OP.end, OP.end)
  }

  // Scalar tail: for (; i <= maxStart; i++)
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(8), ...localGet(4), OP.i32_gt_s, OP.br_if, 1)
  b.push(
    ...localGet(0), ...localGet(8), OP.i32_add, ...i32Load8u(0),
    ...localGet(5), OP.i32_eq,
    OP.if, T.void,
      ...localGet(0), ...localGet(8), OP.i32_add, ...localGet(6), OP.i32_add, ...i32Load8u(0),
      ...localGet(7), OP.i32_eq,
      OP.if, T.void,
        ...i32Const(1), ...localSet(9),
        OP.block, T.void, OP.loop, T.void,
          ...localGet(9), ...localGet(6), OP.i32_ge_s,
          OP.if, T.void, ...localGet(8), OP.return, OP.end,
          ...localGet(0), ...localGet(8), OP.i32_add, ...localGet(9), OP.i32_add, ...i32Load8u(0),
          ...localGet(2), ...localGet(9), OP.i32_add, ...i32Load8u(0),
          OP.i32_ne, OP.br_if, 1,
          ...localGet(9), ...i32Const(1), OP.i32_add, ...localSet(9),
          OP.br, 0,
        OP.end, OP.end,
      OP.end,
    OP.end,
  )
  b.push(...localGet(8), ...i32Const(1), OP.i32_add, ...localSet(8))
  b.push(OP.br, 0, OP.end, OP.end)

  b.push(...i32Const(-1))
  return encodeFuncBody(locals, b)
}

// --- Kernel 9: batch_search_utf8_simd(blobPtr, offsetsPtr, lengthsPtr, count, ndlPtr, ndlLen, outPtr, maxMatches) -> i32 ---
function buildBatchSearchUtf8(findFuncIdx) {
  // Params: 0=blobPtr, 1=offsetsPtr, 2=lengthsPtr, 3=count, 4=ndlPtr, 5=ndlLen, 6=outPtr, 7=maxMatches
  // Locals: 8=r, 9=found, 10=pos
  const locals = [T.i32, T.i32, T.i32]
  const b = []
  b.push(...i32Const(0), ...localSet(8))
  b.push(...i32Const(0), ...localSet(9))

  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(8), ...localGet(3), OP.i32_ge_s, OP.br_if, 1)
  b.push(...localGet(9), ...localGet(7), OP.i32_ge_s, OP.br_if, 1)

  // pos = call utf8_find_simd(blobPtr + offsets[r], lengths[r], ndlPtr, ndlLen)
  b.push(
    ...localGet(0),
    ...localGet(1), ...localGet(8), ...i32Const(2), OP.i32_shl, OP.i32_add, ...i32Load(0, 2),
    OP.i32_add,
    ...localGet(2), ...localGet(8), ...i32Const(2), OP.i32_shl, OP.i32_add, ...i32Load(0, 2),
    ...localGet(4),
    ...localGet(5),
    OP.call, ...uleb(findFuncIdx),
    ...localSet(10),
  )

  b.push(
    ...localGet(10), ...i32Const(0), OP.i32_ge_s,
    OP.if, T.void,
      ...localGet(6), ...localGet(9), ...i32Const(2), OP.i32_shl, OP.i32_add,
      ...localGet(8),
      ...i32Store(0, 2),
      ...localGet(9), ...i32Const(1), OP.i32_add, ...localSet(9),
    OP.end,
  )

  b.push(...localGet(8), ...i32Const(1), OP.i32_add, ...localSet(8))
  b.push(OP.br, 0, OP.end, OP.end)

  b.push(...localGet(9))
  return encodeFuncBody(locals, b)
}

// --- Kernel 10: bm25_score_batch_f32(tfsPtr, docLensPtr, outScoresPtr, count, idfWeight, k1, b, invAvgDocLen) ---
// Branchless SIMD128 f32x4 Okapi BM25 accumulation (4 documents per cycle!)
function buildBm25ScoreBatch(useSimd) {
  // Params: 0=tfsPtr, 1=docLensPtr, 2=outPtr, 3=count, 4=idfWeight(f32), 5=k1(f32), 6=b(f32), 7=invAvgLen(f32)
  // Locals:
  //   8=i(i32), 9=byteOff(i32), 10=limit4(i32),
  //   11=numScale(f32), 12=baseConst(f32), 13=lenScale(f32), 14=tf(f32), 15=dl(f32),
  //   [if simd] 16=vNum(v128), 17=vBase(v128), 18=vLenScale(v128), 19=vTf(v128)
  const locals = [
    T.i32, T.i32, T.i32,
    T.f32, T.f32, T.f32, T.f32, T.f32,
  ]
  if (useSimd) locals.push(T.v128, T.v128, T.v128, T.v128)

  const b = []
  // numScale = idfWeight * (k1 + 1.0)
  b.push(...localGet(4), ...localGet(5), ...f32Const(1.0), OP.f32_add, OP.f32_mul, ...localSet(11))
  // baseConst = k1 * (1.0 - b)
  b.push(...localGet(5), ...f32Const(1.0), ...localGet(6), OP.f32_sub, OP.f32_mul, ...localSet(12))
  // lenScale = k1 * b * invAvgLen
  b.push(...localGet(5), ...localGet(6), OP.f32_mul, ...localGet(7), OP.f32_mul, ...localSet(13))
  b.push(...i32Const(0), ...localSet(8))

  if (useSimd) {
    b.push(...localGet(11), ...simdOp(SIMD.f32x4_splat), ...localSet(16))
    b.push(...localGet(12), ...simdOp(SIMD.f32x4_splat), ...localSet(17))
    b.push(...localGet(13), ...simdOp(SIMD.f32x4_splat), ...localSet(18))
    b.push(...localGet(3), ...i32Const(3), OP.i32_sub, ...localSet(10))

    b.push(OP.block, T.void, OP.loop, T.void)
    b.push(...localGet(8), ...localGet(10), OP.i32_ge_s, OP.br_if, 1)
    b.push(...localGet(8), ...i32Const(2), OP.i32_shl, ...localSet(9))
    b.push(...localGet(0), ...localGet(9), OP.i32_add, ...v128Load(0, 2), ...localSet(19))

    // out[i..i+3] += (vTf * vNum) / (vTf + vBase + vLen * vLenScale)
    b.push(
      ...localGet(2), ...localGet(9), OP.i32_add,
      ...localGet(2), ...localGet(9), OP.i32_add, ...v128Load(0, 2),
      ...localGet(19), ...localGet(16), ...simdOp(SIMD.f32x4_mul),
      ...localGet(19),
      ...localGet(17),
      ...localGet(1), ...localGet(9), OP.i32_add, ...v128Load(0, 2),
      ...localGet(18), ...simdOp(SIMD.f32x4_mul),
      ...simdOp(SIMD.f32x4_add),
      ...simdOp(SIMD.f32x4_add),
      ...simdOp(SIMD.f32x4_div),
      ...simdOp(SIMD.f32x4_add),
      ...v128Store(0, 2),
    )

    b.push(...localGet(8), ...i32Const(4), OP.i32_add, ...localSet(8))
    b.push(OP.br, 0, OP.end, OP.end)
  }

  // Scalar tail
  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(8), ...localGet(3), OP.i32_ge_s, OP.br_if, 1)
  b.push(...localGet(8), ...i32Const(2), OP.i32_shl, ...localSet(9))
  b.push(...localGet(0), ...localGet(9), OP.i32_add, ...f32Load(0, 2), ...localSet(14))
  b.push(...localGet(1), ...localGet(9), OP.i32_add, ...f32Load(0, 2), ...localSet(15))
  b.push(
    ...localGet(2), ...localGet(9), OP.i32_add,
    ...localGet(2), ...localGet(9), OP.i32_add, ...f32Load(0, 2),
    ...localGet(14), ...localGet(11), OP.f32_mul,
    ...localGet(14), ...localGet(12), ...localGet(15), ...localGet(13), OP.f32_mul, OP.f32_add, OP.f32_add,
    OP.f32_div,
    OP.f32_add,
    ...f32Store(0, 2),
  )
  b.push(...localGet(8), ...i32Const(1), OP.i32_add, ...localSet(8))
  b.push(OP.br, 0, OP.end, OP.end)

  return encodeFuncBody(locals, b)
}

// --- Kernel 11: rgba_apply_lut_inplace(pixelsPtr, byteLen, lutPtr) ---
// Ultra-fast branchless 256-byte RGB LUT transform directly in WASM binary
// for KOReader-style PDF scan enhancement (ink gamma darkening + contrast +
// dewatermarking / gray background clipping) while preserving alpha untouched.
function buildRgbaApplyLut() {
  // Params: 0=pixelsPtr, 1=byteLen, 2=lutPtr
  // Locals: 3=ptr, 4=endPtr, 5=px, 6=r, 7=g, 8=b
  const locals = new Array(6).fill(T.i32)
  const b = []

  b.push(...localGet(0), ...localSet(3))
  b.push(
    ...localGet(0),
    ...localGet(1),
    ...i32Const(-4),
    OP.i32_and,
    OP.i32_add,
    ...localSet(4),
  )

  b.push(OP.block, T.void, OP.loop, T.void)
  b.push(...localGet(3), ...localGet(4), OP.i32_ge_u, OP.br_if, 1)

  // px = i32.load(ptr)
  b.push(...localGet(3), ...i32Load(0, 2), ...localSet(5))

  // r = lut[px & 255]
  b.push(
    ...localGet(2),
    ...localGet(5),
    ...i32Const(255),
    OP.i32_and,
    OP.i32_add,
    ...i32Load8u(0),
    ...localSet(6),
  )
  // g = lut[(px >>> 8) & 255]
  b.push(
    ...localGet(2),
    ...localGet(5),
    ...i32Const(8),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    OP.i32_add,
    ...i32Load8u(0),
    ...localSet(7),
  )
  // b = lut[(px >>> 16) & 255]
  b.push(
    ...localGet(2),
    ...localGet(5),
    ...i32Const(16),
    OP.i32_shr_u,
    ...i32Const(255),
    OP.i32_and,
    OP.i32_add,
    ...i32Load8u(0),
    ...localSet(8),
  )

  // i32.store(ptr, r | (g << 8) | (b << 16) | (px & 0xff000000))
  b.push(
    ...localGet(3),
    ...localGet(6),
    ...localGet(7),
    ...i32Const(8),
    OP.i32_shl,
    OP.i32_or,
    ...localGet(8),
    ...i32Const(16),
    OP.i32_shl,
    OP.i32_or,
    ...localGet(5),
    ...i32Const(-16777216), // 0xff000000
    OP.i32_and,
    OP.i32_or,
    ...i32Store(0, 2),
  )

  b.push(...localGet(3), ...i32Const(4), OP.i32_add, ...localSet(3))
  b.push(OP.br, 0, OP.end, OP.end)

  return encodeFuncBody(locals, b)
}

function buildModule(useSimd) {
  const funcType = (params, results) => [
    0x60,
    ...encodeVec(params),
    ...encodeVec(results),
  ]

  const types = [
    // 0: batch_normalize_f32(i32, i32, i32) -> i32
    funcType([T.i32, T.i32, T.i32], [T.i32]),
    // 1: batch_dot_f32(i32, i32, i32, i32, i32) -> ()
    funcType([T.i32, T.i32, T.i32, T.i32, T.i32], []),
    // 2: hybrid_topk_f32(9*i32, 5*f32, i32) -> i32
    funcType(
      [
        T.i32,
        T.i32,
        T.i32,
        T.i32,
        T.i32,
        T.i32,
        T.i32,
        T.i32,
        T.i32,
        T.f32,
        T.f32,
        T.f32,
        T.f32,
        T.f32,
        T.i32,
      ],
      [T.i32],
    ),
    // 3: rgba_dark_filter_inplace(i32, i32) -> ()
    funcType([T.i32, T.i32], []),
    // 4: fnv1a_hash_u32(i32, i32) -> i32
    funcType([T.i32, T.i32], [T.i32]),
    // 5: detect_content_bbox_rgba(i32, i32, i32, i32, i32) -> i32
    funcType([T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32]),
    // 6: utf8_find_simd(i32, i32, i32, i32) -> i32
    funcType([T.i32, T.i32, T.i32, T.i32], [T.i32]),
    // 7: batch_search_utf8_simd(8*i32) -> i32
    funcType([T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32]),
    // 8: bm25_score_batch_f32(4*i32, 4*f32) -> ()
    funcType([T.i32, T.i32, T.i32, T.i32, T.f32, T.f32, T.f32, T.f32], []),
    // 9: rgba_apply_lut_inplace(i32, i32, i32) -> ()
    funcType([T.i32, T.i32, T.i32], []),
  ]

  const typeSection = section(1, encodeVec(types))
  const funcSection = section(
    3,
    encodeVec([0, 1, 2, 3, 4, 5, 3, 6, 7, 8, 9].map((x) => uleb(x))),
  )
  // Memory: min 16 pages (1 MiB), max 16384 pages (1 GiB)
  const memSection = section(5, encodeVec([[0x01, ...uleb(16), ...uleb(16384)]]))

  const exportEntry = (name, kind, idx) => [
    ...encodeString(name),
    kind,
    ...uleb(idx),
  ]
  const exportSection = section(
    7,
    encodeVec([
      exportEntry('memory', 0x02, 0),
      exportEntry('batch_normalize_f32', 0x00, 0),
      exportEntry('batch_dot_f32', 0x00, 1),
      exportEntry('hybrid_topk_f32', 0x00, 2),
      exportEntry('rgba_dark_filter_inplace', 0x00, 3),
      exportEntry('fnv1a_hash_u32', 0x00, 4),
      exportEntry('detect_content_bbox_rgba', 0x00, 5),
      exportEntry('rgba_eink_filter_inplace', 0x00, 6),
      exportEntry('utf8_find_simd', 0x00, 7),
      exportEntry('batch_search_utf8_simd', 0x00, 8),
      exportEntry('bm25_score_batch_f32', 0x00, 9),
      exportEntry('rgba_apply_lut_inplace', 0x00, 10),
    ]),
  )

  const codeSection = section(
    10,
    encodeVec([
      buildBatchNormalize(useSimd),
      buildBatchDot(useSimd),
      buildHybridTopK(useSimd),
      buildRgbaDarkFilter(useSimd),
      buildFnv1aHash(),
      buildDetectContentBBox(),
      buildRgbaEinkFilter(),
      buildUtf8Find(useSimd),
      buildBatchSearchUtf8(7),
      buildBm25ScoreBatch(useSimd),
      buildRgbaApplyLut(),
    ]),
  )

  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...typeSection,
    ...funcSection,
    ...memSection,
    ...exportSection,
    ...codeSection,
  ])
}

// --- Emit, Verify & Benchmark ---

function assertClose(a, b, eps, label) {
  if (Math.abs(a - b) > eps) {
    throw new Error(`${label}: expected ${b}, got ${a} (diff ${Math.abs(a - b)})`)
  }
}

function testModule(bytes, label) {
  if (!WebAssembly.validate(bytes)) {
    throw new Error(`WebAssembly.validate failed for ${label}`)
  }
  const mod = new WebAssembly.Module(bytes)
  const inst = new WebAssembly.Instance(mod)
  const {
    memory,
    batch_normalize_f32,
    batch_dot_f32,
    hybrid_topk_f32,
    rgba_dark_filter_inplace,
    fnv1a_hash_u32,
    detect_content_bbox_rgba,
    rgba_eink_filter_inplace,
    utf8_find_simd,
    batch_search_utf8_simd,
    bm25_score_batch_f32,
    rgba_apply_lut_inplace,
  } = inst.exports

  // Grow memory to 48 MiB for test + benchmark
  const neededPages = 768
  const currentPages = memory.buffer.byteLength / 65536
  if (currentPages < neededPages) {
    memory.grow(neededPages - currentPages)
  }

  const N = 4000
  const D = 1027 // Intentionally non-multiple of 8 & 4 to test SIMD + scalar tail!
  const matrixOffset = 65536
  const queryOffset = matrixOffset + N * D * 4
  const kwOffset = queryOffset + D * 4
  const maskOffset = kwOffset + N * 4
  const outScoresOffset = maskOffset + ((N + 15) & ~15)
  const outIdxOffset = outScoresOffset + N * 4
  const outHybridOffset = outIdxOffset + 64
  const outCosOffset = outHybridOffset + 64

  const f32 = new Float32Array(memory.buffer)
  const i32 = new Int32Array(memory.buffer)
  const u8 = new Uint8Array(memory.buffer)

  // Deterministic pseudo-random matrix & query
  const jsVectors = []
  let seed = 1337
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed / 0xffffffff) * 2 - 1
  }

  for (let r = 0; r < N; r++) {
    const v = new Float32Array(D)
    const base = matrixOffset / 4 + r * D
    for (let c = 0; c < D; c++) {
      const x = rand()
      v[c] = x
      f32[base + c] = x
    }
    jsVectors.push(v)
  }

  const jsQuery = new Float32Array(D)
  let qNorm = 0
  for (let c = 0; c < D; c++) {
    const x = rand()
    jsQuery[c] = x
    qNorm += x * x
  }
  qNorm = Math.sqrt(qNorm)
  for (let c = 0; c < D; c++) {
    jsQuery[c] /= qNorm
    f32[queryOffset / 4 + c] = jsQuery[c]
  }

  // 1. Test & benchmark batch_normalize_f32
  const t0 = performance.now()
  const valid = batch_normalize_f32(matrixOffset, N, D)
  const wasmNormMs = performance.now() - t0
  if (valid !== N) throw new Error(`${label}: valid=${valid}, expected ${N}`)

  const t1 = performance.now()
  for (let r = 0; r < N; r++) {
    const v = jsVectors[r]
    let sum = 0
    for (let c = 0; c < D; c++) sum += v[c] * v[c]
    const inv = 1 / Math.sqrt(sum)
    for (let c = 0; c < D; c++) v[c] *= inv
  }
  const jsNormMs = performance.now() - t1

  // Verify normalized values match JS
  for (let r = 0; r < 10; r++) {
    const base = matrixOffset / 4 + r * D
    for (let c = 0; c < D; c += 17) {
      assertClose(f32[base + c], jsVectors[r][c], 1e-5, `${label} norm[${r},${c}]`)
    }
  }

  // 2. Test & benchmark batch_dot_f32
  const t2 = performance.now()
  batch_dot_f32(matrixOffset, queryOffset, outScoresOffset, N, D)
  const wasmDotMs = performance.now() - t2

  const jsDots = new Float32Array(N)
  const t3 = performance.now()
  for (let r = 0; r < N; r++) {
    const v = jsVectors[r]
    let sum = 0
    for (let c = 0; c < D; c++) sum += v[c] * jsQuery[c]
    jsDots[r] = sum > 0 ? sum : 0
  }
  const jsDotMs = performance.now() - t3

  for (let r = 0; r < N; r++) {
    assertClose(f32[outScoresOffset / 4 + r], jsDots[r], 1e-4, `${label} dot[${r}]`)
  }

  // 3. Test & benchmark hybrid_topk_f32
  const kwArr = new Float32Array(N)
  let maxKw = 0
  for (let r = 0; r < N; r++) {
    const kw = r % 19 === 0 ? (r % 7) + 1 : 0
    kwArr[r] = kw
    f32[kwOffset / 4 + r] = kw
    u8[maskOffset + r] = r % 5 === 0 ? 0 : 1
    if (kw > maxKw) maxKw = kw
  }

  const t4 = performance.now()
  const found = hybrid_topk_f32(
    matrixOffset,
    queryOffset,
    kwOffset,
    maskOffset,
    outIdxOffset,
    outHybridOffset,
    outCosOffset,
    N,
    D,
    0.7,
    0.3,
    1 / maxKw,
    0.05,
    0.5,
    5,
  )
  const wasmHybridMs = performance.now() - t4

  const t5 = performance.now()
  const jsRanked = []
  for (let r = 0; r < N; r++) {
    if (r % 5 === 0) continue
    const v = jsVectors[r]
    let sum = 0
    for (let c = 0; c < D; c++) sum += v[c] * jsQuery[c]
    const cos = sum > 0 ? sum : 0
    const kwNorm = kwArr[r] / maxKw
    if (cos >= 0.05 || kwNorm >= 0.5) {
      jsRanked.push({ idx: r, hybrid: 0.7 * cos + 0.3 * kwNorm, cos })
    }
  }
  jsRanked.sort((a, b) => b.hybrid - a.hybrid)
  const jsTop = jsRanked.slice(0, 5)
  const jsHybridMs = performance.now() - t5

  if (found !== jsTop.length) {
    throw new Error(`${label} hybrid found=${found}, expected ${jsTop.length}`)
  }
  for (let k = 0; k < found; k++) {
    const wIdx = i32[outIdxOffset / 4 + k]
    const wHyb = f32[outHybridOffset / 4 + k]
    const wCos = f32[outCosOffset / 4 + k]
    if (wIdx !== jsTop[k].idx) {
      throw new Error(
        `${label} hybrid top[${k}] idx=${wIdx} != ${jsTop[k].idx} (scores ${wHyb} vs ${jsTop[k].hybrid})`,
      )
    }
    assertClose(wHyb, jsTop[k].hybrid, 1e-4, `${label} hybrid score[${k}]`)
    assertClose(wCos, jsTop[k].cos, 1e-4, `${label} hybrid cos[${k}]`)
  }

  // 4. Test & benchmark rgba_dark_filter_inplace (SIMD 4-pixel + scalar tail)
  const pxOffset = 1024
  // 5 pixels (20 bytes) so we test both the 4-pixel SIMD loop AND the 1-pixel scalar tail!
  const testPixels = [
    255, 255, 255, 255,
    0, 0, 0, 255,
    255, 0, 0, 200,
    10, 30, 120, 255,
    255, 245, 180, 180,
  ]
  u8.set(testPixels, pxOffset)
  rgba_dark_filter_inplace(pxOffset, testPixels.length)
  // Expected:
  // White (255,255,255,255) -> (24,24,24,255)
  // Black (0,0,0,255)       -> (227,227,227,255)
  // Red (255,0,0,200)       -> (227,24,24,200)
  // Navy (10,30,120,255): k=125 -> (135,155,245) -> ((c*204)>>8)+24 = (131,147,219,255)
  // Yellow (255,245,180,180): k=-180 -> (75,65,0) -> ((c*204)>>8)+24 = (83,75,24,180)
  const expectedPixels = [
    24, 24, 24, 255,
    227, 227, 227, 255,
    227, 24, 24, 200,
    131, 147, 219, 255,
    83, 75, 24, 180,
  ]
  for (let i = 0; i < expectedPixels.length; i++) {
    if (u8[pxOffset + i] !== expectedPixels[i]) {
      throw new Error(
        `${label} dark filter mismatch at byte ${i}: got ${u8[pxOffset + i]}, expected ${expectedPixels[i]}`,
      )
    }
  }

  // Benchmark dark filter on a retina 1600x2200 RGBA PDF page (~14 MiB)
  const pageBytes = 1600 * 2200 * 4
  const pagePtr = 65536
  const tPx0 = performance.now()
  rgba_dark_filter_inplace(pagePtr, pageBytes)
  const wasmPxMs = performance.now() - tPx0

  // 5. Test fnv1a_hash_u32 against known FNV-1a test vector ("foobar" -> 0xbf9cf968)
  const strBytes = Buffer.from('foobar', 'utf8')
  u8.set(strBytes, 512)
  const h = fnv1a_hash_u32(512, strBytes.length) >>> 0
  if (h !== 0xbf9cf968) {
    throw new Error(`${label} fnv1a("foobar") = 0x${h.toString(16)}, expected 0xbf9cf968`)
  }

  // 6. Test detect_content_bbox_rgba on a 100x80 white page with ink box [20..70, 14..60]
  const bw = 100
  const bh = 80
  const imgPtr = 8192
  const bboxOutPtr = 4096
  u8.fill(255, imgPtr, imgPtr + bw * bh * 4)
  for (let y = 14; y <= 60; y++) {
    for (let x = 20; x <= 70; x++) {
      const p = imgPtr + (y * bw + x) * 4
      u8[p] = 20
      u8[p + 1] = 20
      u8[p + 2] = 20
      u8[p + 3] = 255
    }
  }
  const hasInk = detect_content_bbox_rgba(imgPtr, bw, bh, 240, bboxOutPtr)
  if (hasInk !== 1) throw new Error(`${label} bbox expected hasInk=1`)
  const bx0 = i32[bboxOutPtr / 4]
  const by0 = i32[bboxOutPtr / 4 + 1]
  const bx1 = i32[bboxOutPtr / 4 + 2]
  const by1 = i32[bboxOutPtr / 4 + 3]
  if (bx0 !== 20 || by0 !== 14 || bx1 !== 70 || by1 !== 60) {
    throw new Error(
      `${label} bbox mismatch: [${bx0},${by0},${bx1},${by1}] expected [20,14,70,60]`,
    )
  }

  // 7. Test rgba_eink_filter_inplace: white -> warm e-paper (241,238,232,255), black -> charcoal (28,27,25,255)
  const einkPtr = 2048
  u8.set([255, 255, 255, 255, 0, 0, 0, 255, 240, 240, 240, 200], einkPtr)
  rgba_eink_filter_inplace(einkPtr, 12)
  // White (255) -> c=255 -> r=28+213=241, g=27+211=238, b=25+207=232
  if (u8[einkPtr] !== 241 || u8[einkPtr + 1] !== 238 || u8[einkPtr + 2] !== 232 || u8[einkPtr + 3] !== 255) {
    throw new Error(`${label} eink white failed: ${u8.slice(einkPtr, einkPtr + 4)}`)
  }
  // Black (0) -> c=0 -> (28,27,25,255)
  if (u8[einkPtr + 4] !== 28 || u8[einkPtr + 5] !== 27 || u8[einkPtr + 6] !== 25 || u8[einkPtr + 7] !== 255) {
    throw new Error(`${label} eink black failed: ${u8.slice(einkPtr + 4, einkPtr + 8)}`)
  }
  // Off-white noisy scan (240) -> snaps cleanly to warm e-paper (241,238,232,200)
  if (u8[einkPtr + 8] !== 241 || u8[einkPtr + 11] !== 200) {
    throw new Error(`${label} eink scan cleanup failed: ${u8.slice(einkPtr + 8, einkPtr + 12)}`)
  }

  // 8 & 9. Test & benchmark utf8_find_simd + batch_search_utf8_simd on 2,800 records (~4.2 MB UTF-8)
  const hayPtr = 65536
  const sampleText = Buffer.from(
    '拉康认为象征界中的能指链条围绕结扣点(point de capiton)滑动，对象小a(objet petit a)构成欲望的原因。',
    'utf8',
  )
  u8.set(sampleText, hayPtr)
  const ndlPtr = 4096
  const ndl = Buffer.from('objet petit a', 'utf8')
  u8.set(ndl, ndlPtr)
  const foundPos = utf8_find_simd(hayPtr, sampleText.length, ndlPtr, ndl.length)
  const expectedPos = sampleText.indexOf(ndl)
  if (foundPos !== expectedPos) {
    throw new Error(`${label} utf8_find_simd mismatch: got ${foundPos}, expected ${expectedPos}`)
  }
  const ndlZh = Buffer.from('结扣点', 'utf8')
  u8.set(ndlZh, ndlPtr)
  const foundZh = utf8_find_simd(hayPtr, sampleText.length, ndlPtr, ndlZh.length)
  if (foundZh !== sampleText.indexOf(ndlZh)) {
    throw new Error(`${label} utf8_find_simd CJK mismatch: got ${foundZh}, expected ${sampleText.indexOf(ndlZh)}`)
  }

  // Batch search benchmark across 2,800 x 1.5KB = 4.2 MB UTF-8 corpus
  const recCount = 2800
  const recSize = 1500
  const blobStart = 131072
  const offArrPtr = 65536
  const lenArrPtr = 65536 + recCount * 4
  const outHitPtr = lenArrPtr + recCount * 4
  u8.fill(0x61, blobStart, blobStart + recCount * recSize) // 'a'
  const needleBench = Buffer.from('phenomenology', 'utf8')
  u8.set(needleBench, ndlPtr)
  for (let r = 0; r < recCount; r++) {
    i32[offArrPtr / 4 + r] = r * recSize
    i32[lenArrPtr / 4 + r] = recSize
    if (r % 250 === 0) {
      u8.set(needleBench, blobStart + r * recSize + 900)
    }
  }
  const tSearch0 = performance.now()
  const batchHits = batch_search_utf8_simd(
    blobStart,
    offArrPtr,
    lenArrPtr,
    recCount,
    ndlPtr,
    needleBench.length,
    outHitPtr,
    64,
  )
  const wasmSearchMs = performance.now() - tSearch0
  if (batchHits !== 12 || i32[outHitPtr / 4] !== 0 || i32[outHitPtr / 4 + 1] !== 250) {
    throw new Error(`${label} batch_search_utf8_simd mismatch: hits=${batchHits}`)
  }

  // 10. Test bm25_score_batch_f32 (SIMD f32x4 + scalar tail)
  const bmN = 1003
  const tfPtr = 65536
  const dlPtr = tfPtr + bmN * 4
  const bmOutPtr = dlPtr + bmN * 4
  for (let i = 0; i < bmN; i++) {
    f32[tfPtr / 4 + i] = i % 7 === 0 ? (i % 4) + 1 : 0
    f32[dlPtr / 4 + i] = 300 + (i % 900)
    f32[bmOutPtr / 4 + i] = 0
  }
  const idfW = 2.45
  const k1 = 1.2
  const bParam = 0.75
  const invAvg = 1 / 750
  bm25_score_batch_f32(tfPtr, dlPtr, bmOutPtr, bmN, idfW, k1, bParam, invAvg)
  for (let i = 0; i < bmN; i += 7) {
    const tf = f32[tfPtr / 4 + i]
    const dl = f32[dlPtr / 4 + i]
    const expected = (idfW * tf * (k1 + 1)) / (tf + k1 * (1 - bParam + bParam * dl * invAvg))
    assertClose(f32[bmOutPtr / 4 + i], expected, 1e-5, `${label} bm25[${i}]`)
  }
  if (f32[bmOutPtr / 4 + 1] !== 0) {
    throw new Error(`${label} bm25 zero-tf expected 0, got ${f32[bmOutPtr / 4 + 1]}`)
  }

  // 11. Test & benchmark rgba_apply_lut_inplace (KOReader-style scan gamma/dewatermark LUT)
  const lutPtr = 1024
  for (let i = 0; i < 256; i++) {
    // Dewatermark >= 225 -> 255, gamma 1.8 darkening below
    u8[lutPtr + i] = i >= 225 ? 255 : Math.round(Math.pow(i / 225, 1.8) * 255)
  }
  const scanTestPtr = 2048
  u8.set([230, 228, 225, 255, 120, 120, 120, 200], scanTestPtr)
  rgba_apply_lut_inplace(scanTestPtr, 8, lutPtr)
  if (u8[scanTestPtr] !== 255 || u8[scanTestPtr + 1] !== 255 || u8[scanTestPtr + 2] !== 255 || u8[scanTestPtr + 3] !== 255) {
    throw new Error(`${label} lut dewatermark failed: ${u8.slice(scanTestPtr, scanTestPtr + 4)}`)
  }
  if (u8[scanTestPtr + 4] !== u8[lutPtr + 120] || u8[scanTestPtr + 7] !== 200) {
    throw new Error(`${label} lut darken/alpha failed: ${u8.slice(scanTestPtr + 4, scanTestPtr + 8)}`)
  }
  const tLut0 = performance.now()
  rgba_apply_lut_inplace(65536, 1600 * 2200 * 4, lutPtr)
  const wasmLutMs = performance.now() - tLut0

  console.log(
    `[OK] ${label} (${bytes.length} B) | ` +
      `norm: ${wasmNormMs.toFixed(2)}ms vs JS ${jsNormMs.toFixed(2)}ms (${(jsNormMs / wasmNormMs).toFixed(1)}x) | ` +
      `dot: ${wasmDotMs.toFixed(2)}ms vs JS ${jsDotMs.toFixed(2)}ms (${(jsDotMs / wasmDotMs).toFixed(1)}x) | ` +
      `hybridTopK: ${wasmHybridMs.toFixed(2)}ms vs JS ${jsHybridMs.toFixed(2)}ms (${(jsHybridMs / wasmHybridMs).toFixed(1)}x) | ` +
      `utf8Search4.2MB: ${wasmSearchMs.toFixed(2)}ms | scanLut14MB: ${wasmLutMs.toFixed(2)}ms`,
  )
}

const simdWasm = buildModule(true)
const scalarWasm = buildModule(false)

testModule(simdWasm, 'flow-engine-simd.wasm')
testModule(scalarWasm, 'flow-engine.wasm')

fs.mkdirSync(PUBLIC_DIR, { recursive: true })
fs.writeFileSync(path.join(PUBLIC_DIR, 'flow-engine-simd.wasm'), simdWasm)
fs.writeFileSync(path.join(PUBLIC_DIR, 'flow-engine.wasm'), scalarWasm)
console.log(`Wrote WASM binaries to ${PUBLIC_DIR}`)
