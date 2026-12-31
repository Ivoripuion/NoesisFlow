#!/usr/bin/env node
/**
 * Compiles JSON preset dictionaries into compact Flow Binary Dictionary (`.fdict`) format.
 *
 * Binary layout (little-endian, 16-byte aligned zero-copy sections):
 *   Header (32 bytes = 8 x u32):
 *     [0] magic = 0x54434446 ("FDCT")
 *     [1] version = 2
 *     [2] entryCount
 *     [3] headJsonOffset         (compact headwords + summaries ONLY, zero bodies!)
 *     [4] headJsonByteLen
 *     [5] bodyOffsetsOffset      (Int32Array[entryCount * 4]: zhOff, zhLen, enOff, enLen)
 *     [6] bodyBlobOffset         (flat raw UTF-8 blob, decoded on demand per entry + loaded into WASM!)
 *     [7] bodyBlobByteLen
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DICT_DIR = path.resolve(__dirname, '../public/dictionaries')

const MAGIC = 0x54434446 // "FDCT"
const VERSION = 2
const HEADER_BYTES = 32

function align16(n) {
  return (n + 15) & ~15
}

function packDictionary(baseName) {
  const jsonPath = path.join(DICT_DIR, `${baseName}.json`)
  const outPath = path.join(DICT_DIR, `${baseName}.fdict`)
  if (!fs.existsSync(jsonPath)) {
    console.warn(`[fdict] Skipping missing ${jsonPath}`)
    return
  }

  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
  const entries = raw.entries || []
  const count = entries.length

  const compactHead = {
    id: raw.id,
    title: raw.title,
    subtitle: raw.subtitle,
    author: raw.author,
    version: raw.version,
    entryCount: count,
    entries: entries.map((e) => ({
      id: e.id,
      letter: e.letter,
      zh: e.zh,
      aliases: e.aliases || [],
      en: e.en || [],
      fr: e.fr || [],
      de: e.de || [],
      other: e.other || [],
      page: e.page,
      summary: e.summary || '',
      seeAlso: e.seeAlso || [],
    })),
  }
  const headJsonBuf = Buffer.from(JSON.stringify(compactHead), 'utf8')

  // Contiguous [zh + '\n' + enBody] per entry so one single slice covers both
  // on-demand decoding AND zero-copy WASM SIMD128 full-text search!
  const bodyOffsets = new Int32Array(count * 4)
  const bodyChunks = []
  let bodyCursor = 0

  for (let i = 0; i < count; i++) {
    const e = entries[i]
    const zhBuf = Buffer.from(e.body || '', 'utf8')
    const enBuf = Buffer.from(e.enBody || '', 'utf8')

    bodyOffsets[i * 4] = bodyCursor
    bodyOffsets[i * 4 + 1] = zhBuf.length
    bodyCursor += zhBuf.length
    bodyChunks.push(zhBuf)

    bodyOffsets[i * 4 + 2] = bodyCursor
    bodyOffsets[i * 4 + 3] = enBuf.length
    bodyCursor += enBuf.length
    bodyChunks.push(enBuf)
  }

  const bodyBlob = Buffer.concat(bodyChunks)
  const bodyOffsetsBuf = Buffer.from(
    bodyOffsets.buffer,
    bodyOffsets.byteOffset,
    bodyOffsets.byteLength,
  )

  const headJsonOffset = align16(HEADER_BYTES)
  const bodyOffsetsOffset = align16(headJsonOffset + headJsonBuf.length)
  const bodyBlobOffset = align16(bodyOffsetsOffset + bodyOffsetsBuf.length)
  const totalBytes = align16(bodyBlobOffset + bodyBlob.length)

  const out = Buffer.alloc(totalBytes)
  const hdr = new DataView(out.buffer, out.byteOffset, HEADER_BYTES)
  hdr.setUint32(0, MAGIC, true)
  hdr.setUint32(4, VERSION, true)
  hdr.setUint32(8, count, true)
  hdr.setUint32(12, headJsonOffset, true)
  hdr.setUint32(16, headJsonBuf.length, true)
  hdr.setUint32(20, bodyOffsetsOffset, true)
  hdr.setUint32(24, bodyBlobOffset, true)
  hdr.setUint32(28, bodyBlob.length, true)

  headJsonBuf.copy(out, headJsonOffset)
  bodyOffsetsBuf.copy(out, bodyOffsetsOffset)
  bodyBlob.copy(out, bodyBlobOffset)

  fs.writeFileSync(outPath, out)
  const jsonBytes = fs.statSync(jsonPath).size
  console.log(
    `[OK] ${baseName}.fdict: ${count} entries | headJSON=${(
      headJsonBuf.length / 1024
    ).toFixed(1)} KB (${(jsonBytes / headJsonBuf.length).toFixed(
      1,
    )}x smaller parse!) | total=${(out.length / 1024).toFixed(1)} KB (vs ${(
      jsonBytes / 1024
    ).toFixed(1)} KB JSON)`,
  )
}

packDictionary('lacan-evans')
packDictionary('western-phil')
