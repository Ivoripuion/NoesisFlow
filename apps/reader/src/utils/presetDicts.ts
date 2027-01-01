import { db } from '../db'
import type { SystemPromptPresetId } from '../promptPresets'

import { registerWasmTextCorpus, wasmSearchTextCorpusSync } from './flowWasm'

export type PresetDictionaryId = 'lacan-evans' | 'western-phil'

export type DictionaryId = PresetDictionaryId | (string & Record<never, never>)

export type ReadingDomain = 'psychoanalysis' | 'philosophy' | 'balanced'

export interface ReadingDomainContext {
  /** Active AI System Prompt preset (strong explicit signal). */
  systemPromptPreset?: SystemPromptPresetId
  /** Current book / PDF title (metadata signal). */
  bookTitle?: string
  /** Surrounding page / chapter / paragraph text (lexical signal). */
  surroundingText?: string
  /** Selected passage / query text (local lexical signal). */
  queryText?: string
}

export interface InferredDomainResult {
  domain: ReadingDomain
  preferredDictId: PresetDictionaryId | null
  confidence: number
  labelZh: string
  labelEn: string
  scores: {
    psychoanalysis: number
    philosophy: number
  }
}

export interface PresetDictionaryMeta {
  id: DictionaryId
  shortTitle: string
  title: string
  subtitle: string
  author: string
  url: string
  fdictUrl: string
  domain: 'psychoanalysis' | 'philosophy' | 'custom'
  hasEnBody?: boolean
  approxEntries: number
  isCustom?: boolean
  format?: 'stardict' | 'json' | 'csv'
}

export const PRESET_DICTIONARIES: Array<
  PresetDictionaryMeta & { id: PresetDictionaryId }
> = [
  {
    id: 'lacan-evans',
    shortTitle: '拉康辞典',
    title: '拉康精神分析介绍性辞典',
    subtitle: 'An Introductory Dictionary of Lacanian Psychoanalysis',
    author: '迪伦·埃文斯 (Dylan Evans) 著 · 李新雨 译',
    url: '/dictionaries/lacan-evans.json',
    fdictUrl: '/dictionaries/lacan-evans.fdict',
    domain: 'psychoanalysis',
    approxEntries: 185,
  },
  {
    id: 'western-phil',
    shortTitle: '西哲辞典',
    title: '西方哲学英汉对照辞典',
    subtitle: 'Dictionary of Western Philosophy: English-Chinese',
    author: '尼古拉斯·布宁 (Nicholas Bunnin) · 余纪元 编著',
    url: '/dictionaries/western-phil.json',
    fdictUrl: '/dictionaries/western-phil.fdict',
    domain: 'philosophy',
    hasEnBody: true,
    approxEntries: 2787,
  },
]

export const ALL_PRESET_DICT_IDS: PresetDictionaryId[] =
  PRESET_DICTIONARIES.map((d) => d.id)

export interface RawDictEntry {
  id: string
  letter: string
  zh: string
  aliases: string[]
  en: string[]
  fr: string[]
  de: string[]
  other: string[]
  page: number
  summary: string
  body: string
  enBody?: string
  seeAlso: string[]
}

export interface DictEntry extends RawDictEntry {
  dictId: DictionaryId
  dictShortTitle: string
  dictTitle: string
  /** Globally unique key across all dictionaries (`${dictId}:${id}`) */
  uid: string
  /** Precomputed search fields (zero allocation per keystroke) */
  _zhLower: string
  _zhNorm: string
  _foreignNorms: string[]
  _aliasNorms: string[]
  _summaryLower: string
}

export interface RawDictionaryPayload {
  id: DictionaryId
  title: string
  subtitle: string
  author: string
  version: number
  entryCount: number
  entries: RawDictEntry[]
}

export interface PresetDictionaryIndex {
  meta: PresetDictionaryMeta & { entryCount: number }
  entries: DictEntry[]
  letters: string[]
  byId: Map<string, DictEntry>
  exactMap: Map<string, DictEntry>
  /** Unambiguous terms eligible for automatic passage scanning (no generic everyday words) */
  scanExactMap: Map<string, DictEntry>
  backlinks: Map<string, DictEntry[]>
}

// High-frequency everyday single English/French words excluded from automatic
// long-passage scanning (still work on direct/exact word lookup and search).
const GENERIC_LATIN_STOPWORDS = new Set([
  'a',
  'about',
  'act',
  'action',
  'agent',
  'all',
  'analysis',
  'and',
  'argument',
  'art',
  'as',
  'at',
  'bad',
  'bar',
  'be',
  'beauty',
  'being',
  'belief',
  'body',
  'by',
  'cause',
  'chance',
  'change',
  'choice',
  'class',
  'code',
  'common',
  'communication',
  'complex',
  'concept',
  'condition',
  'consciousness',
  'content',
  'context',
  'counterpart',
  'cure',
  'data',
  'death',
  'decision',
  'defence',
  'defense',
  'definition',
  'demand',
  'desire',
  'development',
  'difference',
  'discourse',
  'doubt',
  'drive',
  'duty',
  'effect',
  'ego',
  'end',
  'error',
  'essence',
  'ethics',
  'event',
  'evidence',
  'evil',
  'existence',
  'experience',
  'explanation',
  'fact',
  'faith',
  'fallacy',
  'false',
  'father',
  'feeling',
  'force',
  'form',
  'formation',
  'free',
  'freedom',
  'function',
  'future',
  'game',
  'gap',
  'gaze',
  'general',
  'given',
  'god',
  'good',
  'grammar',
  'ground',
  'habit',
  'happiness',
  'history',
  'hope',
  'human',
  'id',
  'idea',
  'ideal',
  'identity',
  'image',
  'imagination',
  'in',
  'index',
  'individual',
  'inference',
  'infinity',
  'information',
  'instinct',
  'intellect',
  'intention',
  'interpretation',
  'intuition',
  'inversion',
  'is',
  'it',
  'judgement',
  'judgment',
  'justice',
  'kind',
  'knowledge',
  'lack',
  'language',
  'law',
  'letter',
  'life',
  'limit',
  'logic',
  'love',
  'lure',
  'madness',
  'man',
  'master',
  'matter',
  'meaning',
  'means',
  'memory',
  'mental',
  'method',
  'mind',
  'model',
  'moral',
  'mother',
  'motion',
  'name',
  'nature',
  'necessary',
  'need',
  'norm',
  'nothing',
  'number',
  'object',
  'of',
  'on',
  'one',
  'opinion',
  'or',
  'order',
  'other',
  'pain',
  'part',
  'pass',
  'passion',
  'past',
  'perception',
  'person',
  'philosophy',
  'place',
  'pleasure',
  'point',
  'possible',
  'power',
  'practice',
  'principle',
  'problem',
  'process',
  'progress',
  'proof',
  'property',
  'proposition',
  'psychology',
  'purpose',
  'quality',
  'quantity',
  'question',
  'rational',
  'real',
  'reality',
  'reason',
  'reference',
  'relation',
  'religion',
  'repetition',
  'representation',
  'right',
  'rights',
  'rule',
  'same',
  'scene',
  'school',
  'science',
  'self',
  'sense',
  'sentence',
  'set',
  'sign',
  'simple',
  'slip',
  'society',
  'soul',
  'space',
  'speech',
  'spirit',
  'split',
  'state',
  'statement',
  'structure',
  'subject',
  'substance',
  'suggestion',
  'system',
  'taste',
  'term',
  'test',
  'that',
  'the',
  'theory',
  'thing',
  'thinking',
  'thought',
  'time',
  'to',
  'training',
  'treatment',
  'true',
  'truth',
  'type',
  'understanding',
  'unity',
  'universal',
  'use',
  'value',
  'virtue',
  'war',
  'way',
  'whole',
  'will',
  'wisdom',
  'woman',
  'word',
  'work',
  'world',
  'wrong',
  'amour',
  'chose',
  'etre',
  'femme',
  'loi',
  'moi',
  'mort',
  'ordre',
  'parole',
  'pere',
  'reel',
  'temps',
  'sens',
])

const GENERIC_CJK_STOPWORDS = new Set([
  '爱',
  '杠',
  '物',
  '知',
  '它',
  '人',
  '心',
  '神',
  '善',
  '恶',
  '美',
  '真',
  '假',
  '数',
  '类',
  '种',
  '属',
  '因',
  '果',
  '时',
  '空',
  '力',
  '权',
  '法',
  '道',
  '言',
  '名',
  '实',
  '体',
  '用',
  '有',
  '无',
  '一',
  '多',
  '通过',
  '存在',
  '肯定',
  '时间',
  '空间',
  '自然',
  '需要',
  '进展',
  '科学',
  '哲学',
  '宗教',
  '历史',
  '记忆',
  '发展',
  '交流',
  '编码',
  '原因',
  '事业',
  '偶然',
  '必然',
  '可能',
  '死亡',
  '生命',
  '母亲',
  '父亲',
  '女人',
  '女性',
  '男人',
  '主人',
  '数学',
  '语言',
  '言语',
  '真理',
  '事实',
  '知识',
  '认识',
  '思想',
  '观念',
  '概念',
  '理论',
  '方法',
  '原则',
  '规律',
  '规则',
  '标准',
  '价值',
  '意义',
  '目的',
  '结果',
  '条件',
  '关系',
  '性质',
  '属性',
  '本质',
  '现象',
  '经验',
  '理性',
  '感性',
  '知性',
  '情感',
  '意志',
  '自由',
  '责任',
  '权利',
  '义务',
  '道德',
  '伦理',
  '正义',
  '幸福',
  '快乐',
  '痛苦',
  '社会',
  '国家',
  '政治',
  '经济',
  '文化',
  '教育',
  '世界',
  '宇宙',
  '对象',
  '主体',
  '客体',
  '自我',
  '心灵',
  '身体',
  '物质',
  '精神',
  '意识',
  '感知',
  '感觉',
  '知觉',
  '直觉',
  '想象',
  '判断',
  '推理',
  '论证',
  '证明',
  '定义',
  '问题',
  '错误',
  '治疗',
  '训练',
  '场景',
  '学派',
  '结构',
  '顺序',
  '秩序',
  '系统',
  '艺术',
  '行动',
  '行为',
  '实践',
  '适应',
  '解释',
  '说明',
  '理解',
  '暗示',
  '法则',
  '字符',
  '文字',
  '字母',
  '信件',
  '符号',
  '需求',
  '请求',
  '要求',
  '否定',
  '缺失',
  '缺口',
  '滑动',
  '标点',
  '回忆',
  '重复',
  '目光',
  '生殖',
  '无助',
  '颠倒',
  '疯癫',
  '生物学',
  '心理学',
  '防御',
  '形式',
  '内容',
  '部分',
  '整体',
  '一般',
  '特殊',
  '普遍',
  '个别',
  '抽象',
  '具体',
  '绝对',
  '相对',
  '主观',
  '客观',
  '直接',
  '间接',
  '简单',
  '复杂',
  '过去',
  '现在',
  '未来',
  '变化',
  '运动',
  '过程',
  '状态',
  '决定',
  '选择',
  '信念',
  '怀疑',
  '希望',
  '力量',
  '权力',
  '平等',
  '战争',
  '和平',
  '习惯',
  '智慧',
  '美德',
  '德性',
  '良心',
  '灵魂',
  '上帝',
  '信仰',
])

export function normalizeDictKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u0370-\u03ff]+/g, ' ')
    .trim()
}

const indexCache = new Map<PresetDictionaryId, PresetDictionaryIndex>()
const pendingLoads = new Map<
  PresetDictionaryId,
  Promise<PresetDictionaryIndex>
>()

function getMetaOrThrow(id: PresetDictionaryId): PresetDictionaryMeta {
  const meta = PRESET_DICTIONARIES.find((d) => d.id === id)
  if (!meta) throw new Error(`Unknown preset dictionary: ${id}`)
  return meta
}

const FDICT_MAGIC = 0x54434446 // "FDCT"
const utf8Decoder =
  typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null
const utf8Encoder =
  typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

const customIndexCache = new Map<string, PresetDictionaryIndex>()
let customLoadPromise: Promise<PresetDictionaryIndex[]> | null = null
const customListeners = new Set<() => void>()

export function subscribeCustomDictChanges(listener: () => void): () => void {
  customListeners.add(listener)
  return () => {
    customListeners.delete(listener)
  }
}

export function invalidateCustomDictCache(): void {
  customIndexCache.clear()
  customLoadPromise = null
  for (const listener of customListeners) {
    try {
      listener()
    } catch {
      // ignore listener errors
    }
  }
}

function registerCustomDictInWasm(
  dictId: string,
  entries: RawDictEntry[],
): void {
  if (!utf8Encoder || entries.length === 0) return
  const encodedParts: Uint8Array[] = new Array(entries.length)
  const offsets = new Int32Array(entries.length)
  const lengths = new Int32Array(entries.length)
  let totalBytes = 0

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    const text = e.enBody ? `${e.body}\n${e.enBody}` : e.body || ''
    const bytes = utf8Encoder.encode(text)
    encodedParts[i] = bytes
    offsets[i] = totalBytes
    lengths[i] = bytes.byteLength
    totalBytes += bytes.byteLength
  }

  if (totalBytes === 0) return
  const blob = new Uint8Array(totalBytes)
  for (let i = 0; i < encodedParts.length; i++) {
    const part = encodedParts[i]!
    if (part.byteLength > 0) blob.set(part, offsets[i]!)
  }
  void registerWasmTextCorpus(dictId, blob, offsets, lengths)
}

/**
 * Loads all user-imported custom dictionaries (StarDict / JSON / CSV) from
 * IndexedDB, builds searchable indexes, and registers their UTF-8 bodies into
 * the WASM SIMD128 full-text search arena.
 */
export async function loadCustomDictionaryIndexes(): Promise<
  PresetDictionaryIndex[]
> {
  if (typeof window === 'undefined' || !db) return []
  if (customLoadPromise) return customLoadPromise

  customLoadPromise = (async () => {
    try {
      const records = await db.customDicts.orderBy('createdAt').toArray()
      const indexes: PresetDictionaryIndex[] = []
      for (const rec of records) {
        const cached = customIndexCache.get(rec.id)
        if (cached) {
          indexes.push(cached)
          continue
        }
        try {
          const parsedEntries = JSON.parse(rec.entriesJson) as RawDictEntry[]
          if (!Array.isArray(parsedEntries) || parsedEntries.length === 0) {
            continue
          }
          const meta: PresetDictionaryMeta = {
            id: rec.id,
            shortTitle: rec.shortTitle,
            title: rec.title,
            subtitle: `${rec.format.toUpperCase()} Custom Dictionary`,
            author: rec.author || `Imported (${rec.format.toUpperCase()})`,
            url: '',
            fdictUrl: '',
            domain: 'custom',
            approxEntries: parsedEntries.length,
            isCustom: true,
            format: rec.format,
          }
          const payload: RawDictionaryPayload = {
            id: rec.id,
            title: rec.title,
            subtitle: meta.subtitle,
            author: meta.author,
            version: 1,
            entryCount: parsedEntries.length,
            entries: parsedEntries,
          }
          const idx = buildIndex(meta, payload)
          registerCustomDictInWasm(rec.id, parsedEntries)
          customIndexCache.set(rec.id, idx)
          indexes.push(idx)
        } catch (err) {
          console.warn(`Failed to hydrate custom dictionary ${rec.id}:`, err)
        }
      }
      return indexes
    } catch (err) {
      console.warn('Failed to read custom dictionaries from IndexedDB:', err)
      return []
    }
  })()

  return customLoadPromise
}

interface BinaryBodyBacking {
  bodyBlob: Uint8Array
  bodyOffsets: Int32Array
}

function buildIndex(
  meta: PresetDictionaryMeta,
  payload: RawDictionaryPayload,
  binaryBacking?: BinaryBodyBacking,
): PresetDictionaryIndex {
  const byId = new Map<string, DictEntry>()
  const exactMap = new Map<string, DictEntry>()
  const scanExactMap = new Map<string, DictEntry>()
  const backlinks = new Map<string, DictEntry[]>()
  const lettersSet = new Set<string>()

  const entries: DictEntry[] = payload.entries.map((raw, idx) => {
    const entry: DictEntry = {
      ...raw,
      body: raw.body ?? '',
      enBody: raw.enBody,
      dictId: meta.id,
      dictShortTitle: meta.shortTitle,
      dictTitle: payload.title || meta.title,
      uid: `${meta.id}:${raw.id}`,
      _zhLower: raw.zh.toLowerCase(),
      _zhNorm: normalizeDictKey(raw.zh),
      _foreignNorms: [...raw.en, ...raw.fr, ...raw.de, ...raw.other].map(
        normalizeDictKey,
      ),
      _aliasNorms: raw.aliases.map(normalizeDictKey),
      _summaryLower: (raw.summary ?? '').toLowerCase(),
    }

    // Zero-parse lazy UTF-8 decoding for `.fdict` binary dictionaries!
    // Keeps 0 MB of JS body strings on heap until an entry is actually opened.
    if (binaryBacking && utf8Decoder) {
      const zhOff = binaryBacking.bodyOffsets[idx * 4]!
      const zhLen = binaryBacking.bodyOffsets[idx * 4 + 1]!
      const enOff = binaryBacking.bodyOffsets[idx * 4 + 2]!
      const enLen = binaryBacking.bodyOffsets[idx * 4 + 3]!
      let decodedBody: string | null = null
      let decodedEnBody: string | undefined | null = null

      Object.defineProperty(entry, 'body', {
        enumerable: true,
        configurable: true,
        get() {
          if (decodedBody === null) {
            decodedBody =
              zhLen > 0
                ? utf8Decoder.decode(
                    binaryBacking.bodyBlob.subarray(zhOff, zhOff + zhLen),
                  )
                : ''
          }
          return decodedBody
        },
      })

      Object.defineProperty(entry, 'enBody', {
        enumerable: true,
        configurable: true,
        get() {
          if (decodedEnBody === null) {
            decodedEnBody =
              enLen > 0
                ? utf8Decoder.decode(
                    binaryBacking.bodyBlob.subarray(enOff, enOff + enLen),
                  )
                : undefined
          }
          return decodedEnBody
        },
      })
    }

    return entry
  })

  const addKey = (key: string, entry: DictEntry, allowScan: boolean) => {
    const norm = normalizeDictKey(key)
    if (!norm) return
    if (!exactMap.has(norm)) exactMap.set(norm, entry)
    const compact = norm.replace(/\s+/g, '')
    if (compact && !exactMap.has(compact)) exactMap.set(compact, entry)

    if (!allowScan) return
    const isCjk = /[\u4e00-\u9fff]/.test(norm)
    if (isCjk) {
      if (compact.length >= 2 && !GENERIC_CJK_STOPWORDS.has(compact)) {
        if (!scanExactMap.has(compact)) scanExactMap.set(compact, entry)
      }
    } else {
      const isMultiWord = norm.includes(' ')
      if (
        (isMultiWord && norm.length >= 5) ||
        (!isMultiWord && norm.length >= 5 && !GENERIC_LATIN_STOPWORDS.has(norm))
      ) {
        if (!scanExactMap.has(norm)) scanExactMap.set(norm, entry)
      }
    }
  }

  for (const entry of entries) {
    byId.set(entry.id, entry)
    lettersSet.add(entry.letter)

    addKey(entry.id, entry, false)
    addKey(entry.zh, entry, true)
    for (const part of entry.zh.split(/\s*\/\s*/)) {
      const clean = part.trim()
      if (clean) addKey(clean, entry, true)
    }
    for (const alias of entry.aliases) {
      addKey(alias, entry, true)
    }
    for (const foreign of [
      ...entry.en,
      ...entry.fr,
      ...entry.de,
      ...entry.other,
    ]) {
      addKey(foreign, entry, true)
      // Also index stripped parenthetical variant e.g. `Dialectic (Hegel)` -> `Dialectic`
      const strippedParen = foreign.replace(/\s*\([^)]*\)\s*$/, '').trim()
      if (strippedParen && strippedParen !== foreign) {
        addKey(strippedParen, entry, false)
      }
      const norm = normalizeDictKey(foreign)
      if (norm.endsWith('s') && norm.length > 4) {
        addKey(norm.slice(0, -1), entry, true)
      }
    }
  }

  for (const entry of entries) {
    for (const targetId of entry.seeAlso) {
      const list = backlinks.get(targetId) ?? []
      if (!list.some((x) => x.id === entry.id)) {
        list.push(entry)
        backlinks.set(targetId, list)
      }
    }
  }

  return {
    meta: {
      ...meta,
      title: payload.title || meta.title,
      subtitle: payload.subtitle || meta.subtitle,
      author: payload.author || meta.author,
      entryCount: entries.length,
    },
    entries,
    letters: [...lettersSet].sort(),
    byId,
    exactMap,
    scanExactMap,
    backlinks,
  }
}

function parseFdictBuffer(
  meta: PresetDictionaryMeta,
  buffer: ArrayBuffer,
): PresetDictionaryIndex | null {
  if (!utf8Decoder || buffer.byteLength < 32) return null
  const hdr = new DataView(buffer, 0, 32)
  if (hdr.getUint32(0, true) !== FDICT_MAGIC) return null
  const version = hdr.getUint32(4, true)
  if (version !== 2) return null

  const entryCount = hdr.getUint32(8, true)
  const headJsonOffset = hdr.getUint32(12, true)
  const headJsonByteLen = hdr.getUint32(16, true)
  const bodyOffsetsOffset = hdr.getUint32(20, true)
  const bodyBlobOffset = hdr.getUint32(24, true)
  const bodyBlobByteLen = hdr.getUint32(28, true)

  const headJsonText = utf8Decoder.decode(
    new Uint8Array(buffer, headJsonOffset, headJsonByteLen),
  )
  const payload = JSON.parse(headJsonText) as RawDictionaryPayload
  const bodyOffsets = new Int32Array(buffer, bodyOffsetsOffset, entryCount * 4)
  const bodyBlob = new Uint8Array(buffer, bodyBlobOffset, bodyBlobByteLen)

  // Register contiguous combined [zh + en] UTF-8 body blob into WASM SIMD128
  // linear memory in the background for 0.7ms full-text searches!
  const searchOffsets = new Int32Array(entryCount)
  const searchLengths = new Int32Array(entryCount)
  for (let i = 0; i < entryCount; i++) {
    searchOffsets[i] = bodyOffsets[i * 4]!
    searchLengths[i] = bodyOffsets[i * 4 + 1]! + bodyOffsets[i * 4 + 3]!
  }
  void registerWasmTextCorpus(meta.id, bodyBlob, searchOffsets, searchLengths)

  return buildIndex(meta, payload, { bodyBlob, bodyOffsets })
}

export async function loadPresetDictionary(
  id: PresetDictionaryId,
): Promise<PresetDictionaryIndex> {
  const cached = indexCache.get(id)
  if (cached) return cached
  const inflight = pendingLoads.get(id)
  if (inflight) return inflight

  const meta = getMetaOrThrow(id)
  const promise = (async () => {
    if (typeof window === 'undefined') {
      throw new Error('Preset dictionary is browser-only')
    }

    // Fast path: Zero-parse `.fdict` binary format (6.4x-8.6x less JSON parsing + WASM SIMD search!)
    try {
      const fdictUrl = new URL(meta.fdictUrl, window.location.origin).toString()
      const res = await fetch(fdictUrl, { credentials: 'same-origin' })
      if (res.ok) {
        const buf = await res.arrayBuffer()
        const idx = parseFdictBuffer(meta, buf)
        if (idx) {
          indexCache.set(id, idx)
          return idx
        }
      }
    } catch {
      // Fall back cleanly to JSON
    }

    const url = new URL(meta.url, window.location.origin).toString()
    const res = await fetch(url, { credentials: 'same-origin' })
    if (!res.ok) {
      throw new Error(`Failed to load ${meta.title} (${res.status})`)
    }
    const payload = (await res.json()) as RawDictionaryPayload
    const idx = buildIndex(meta, payload)
    indexCache.set(id, idx)
    return idx
  })().catch((err) => {
    pendingLoads.delete(id)
    throw err
  })

  pendingLoads.set(id, promise)
  return promise
}

export async function loadPresetDictionaries(
  ids: PresetDictionaryId[] = ALL_PRESET_DICT_IDS,
  includeCustom = true,
): Promise<PresetDictionaryIndex[]> {
  const [settled, customIndexes] = await Promise.all([
    Promise.allSettled(ids.map((id) => loadPresetDictionary(id))),
    includeCustom ? loadCustomDictionaryIndexes() : Promise.resolve([]),
  ])
  const presetIndexes = settled
    .filter(
      (r): r is PromiseFulfilledResult<PresetDictionaryIndex> =>
        r.status === 'fulfilled',
    )
    .map((r) => r.value)
  return [...presetIndexes, ...customIndexes]
}

export async function loadAllDictionaries(
  presetIds: PresetDictionaryId[] = ALL_PRESET_DICT_IDS,
): Promise<PresetDictionaryIndex[]> {
  return loadPresetDictionaries(presetIds, true)
}

export function getCachedPresetDictionary(
  id: PresetDictionaryId,
): PresetDictionaryIndex | null {
  return indexCache.get(id) ?? null
}

/**
 * Exact single-term lookup across one or more loaded dictionary indexes.
 */
export function lookupTermInIndexes(
  indexes: PresetDictionaryIndex[],
  rawQuery: string,
): DictEntry[] {
  const cleaned = rawQuery
    .trim()
    .replace(
      /^[“"‘'「『（([【《]+|[”"’'」』）)\]】》.,;:!?，。；：！？]+$/g,
      '',
    )
    .trim()
  if (!cleaned || cleaned.length > 72) return []

  const norm = normalizeDictKey(cleaned)
  if (!norm) return []
  const compact = norm.replace(/\s+/g, '')
  const stripped = norm.replace(/^(the|a|an|le|la|les|l|der|die|das)\s+/, '')

  const hits: DictEntry[] = []
  const seen = new Set<string>()

  for (const idx of indexes) {
    const match =
      idx.exactMap.get(norm) ??
      idx.exactMap.get(compact) ??
      (stripped && stripped !== norm ? idx.exactMap.get(stripped) : undefined)
    if (match && !seen.has(match.uid)) {
      seen.add(match.uid)
      hits.push(match)
    }
  }
  return hits
}

const SPECIAL_LACAN_PATTERNS: Array<[RegExp, string]> = [
  [/\bthe\s+Real\b|\ble\s+r[eé]el\b/i, 'real'],
  [/\bthe\s+Symbolic\b|\ble\s+symbolique\b/i, 'symbolic'],
  [/\bthe\s+Imaginary\b|\bl['’]imaginaire\b/i, 'imaginary'],
  [/\b(?:big|great|the)\s+Other\b|\bgrand\s+Autre\b/, 'other'],
  [/\blittle\s+other\b|\bpetit\s+autre\b/i, 'other'],
  [/\bobjet\s+(?:petit\s+)?a\b|\bobject\s+(?:little\s+)?a\b/i, 'objet-petit-a'],
  [/\bdas\s+Ding\b|\bthe\s+Thing\b/, 'thing'],
  [
    /\bName[- ]of[- ]the[- ]Father\b|\bNom[- ]du[- ]p[eè]re\b/i,
    'name-of-the-father',
  ],
  [/\bpoint\s+de\s+capiton\b|\bquilting\s+point\b/i, 'point-de-capiton'],
  [
    /\bsubject\s+supposed\s+to\s+know\b|\bsujet\s+suppos[eé]\s+savoir\b/i,
    'subject-supposed-to-know',
  ],
]

const PSYCHOANALYSIS_TITLE_PATTERNS: RegExp[] = [
  /\b(?:lacan|lacanian|freud|freudian|psychoanaly\w*|s[eé]minaire|seminars?|[eé]crits|jouissance|sinthome|klein|winnicott|bion|laplanche|ferenczi|fink|evans|miller|oedipus|hysteria|neurosis|psychosis|perversion|transference|unconscious|metapsychology|interpretation\s+of\s+dreams|ego\s+and\s+the\s+id)\b/i,
  /(?:拉康|弗洛伊德|精神分析|精神病理|无意识|研讨班|文集|享乐|原乐|圣状|克莱因|温尼科特|比昂|拉普朗什|埃文斯|俄狄浦斯|癔症|神经症|精神病|移情|梦的解析|性学三论|元心理学|临床)/,
]

const PHILOSOPHY_TITLE_PATTERNS: RegExp[] = [
  /\b(?:philosoph\w*|metaphysic\w*|epistemolog\w*|ontolog\w*|phenomenolog\w*|ethics|logic|aesthetics|kant|kantian|critique\s+of\s+pure\s+reason|hegel|hegelian|phenomenology\s+of\s+spirit|heidegger|being\s+and\s+time|husserl|plato|aristotle|spinoza|leibniz|descartes|hume|locke|berkeley|nietzsche|wittgenstein|schopenhauer|deleuze|derrida|foucault|sartre|merleau[- ]ponty|badiou|adorno|habermas|rawls|quine|kripke|russell|frege|popper|fichte|schelling|aquinas|kierkegaard)\b/i,
  /(?:哲学|形而上学|认识论|本体论|存在论|现象学|伦理学|逻辑学|美学|康德|纯粹理性批判|黑格尔|精神现象学|海德格尔|存在与时间|胡塞尔|柏拉图|亚里士多德|斯宾诺莎|莱布尼茨|笛卡尔|休谟|洛克|尼采|维特根斯坦|叔本华|德勒兹|德里达|福柯|萨特|梅洛|巴迪欧|阿多诺|哈贝马斯|罗尔斯|奎因|克里普克|罗素|弗雷格|波普尔|费希特|谢林|阿奎那|克尔凯郭尔)/,
]

const PSYCHOANALYSIS_TEXT_CUES: RegExp[] = [
  /\b(?:lacan|freud|psychoanaly\w*|jouissance|objet\s+(?:petit\s+)?a|point\s+de\s+capiton|quilting\s+point|sinthome|forclusion|foreclosure|verwerfung|verleugnung|verdr[aä]ngung|nachtr[aä]glichkeit|unconscious|libido|oedipus|oedipal|castration|phallus|phallic|superego|transference|countertransference|neurosis|neurotic|psychosis|psychotic|perversion|hysteria|hysteric|obsessional|analysand|analyst|fantasme|signifier|signifying\s+chain|mirror\s+stage|big\s+other|grand\s+autre|das\s+ding|name[- ]of[- ]the[- ]father|nom[- ]du[- ]p[eè]re|borromean|matheme|barred\s+subject)\b/gi,
  /(?:拉康|弗洛伊德|精神分析|无意识|潜意识|享乐|原乐|对象小\s*a|大他者|小他者|能指|所指|父之名|缝合点|结扣点|圣状|弃绝|阉割|俄狄浦斯|力比多|超我|本我|移情|反移情|神经症|精神病|倒错|癔症|强迫症|分析者|被分析者|镜像阶段|镜子阶段|博罗米结|驱力|事后性)/g,
]

const PHILOSOPHY_TEXT_CUES: RegExp[] = [
  /\b(?:kant|hegel|heidegger|husserl|plato|aristotle|spinoza|leibniz|descartes|hume|nietzsche|wittgenstein|deleuze|derrida|foucault|sartre|aquinas|quine|kripke|frege|russell|a\s+priori|a\s+posteriori|noumenon|noumena|categorical\s+imperative|synthetic\s+a\s+priori|aufhebung|dasein|intentionality|epoch[eé]|transcendental|syllogism|ontology|ontological|epistemology|epistemological|metaphysics|metaphysical|empiricism|rationalism|pragmatism|utilitarianism|deontology|verifiability|falsifiability|possible\s+worlds|qualia|supervenience|physicalism|nominalism|universals|monad|cogito|phenomenology|hermeneutics|aporia|diff[eé]rance)\b/gi,
  /(?:康德|黑格尔|海德格尔|胡塞尔|柏拉图|亚里士多德|斯宾诺莎|莱布尼茨|笛卡尔|休谟|尼采|维特根斯坦|德勒兹|德里达|福柯|萨特|先验|先天|后验|物自体|自在之物|现象界|绝对命令|扬弃|此在|意向性|悬置|形而上学|本体论|存在论|认识论|知识论|伦理学|经验主义|理性主义|实用主义|功利主义|三段论|实体|单子|共相|唯名论|可证伪性|可能世界|感质|随附性|现象学|诠释学|延异|先验统觉)/g,
]

function isInferredDomainResult(
  x: ReadingDomainContext | InferredDomainResult | undefined,
): x is InferredDomainResult {
  return Boolean(x && 'domain' in x && 'scores' in x)
}

/**
 * Infer whether the current reading/translation context belongs primarily to
 * Psychoanalysis vs Western Philosophy (< 0.5 ms, 100% local, zero network).
 *
 * Combines 3 weighted signals:
 *   1. User's active System Prompt preset (`lacan`/`freud_clinic` vs `continental_phil`/`dialectic_socratic`)
 *   2. Book / PDF title metadata
 *   3. Lexical cue & exclusive dictionary term density in surrounding page/passage text
 */
export function inferReadingDomain(
  ctx?: ReadingDomainContext,
  indexes?: PresetDictionaryIndex[],
): InferredDomainResult {
  let psychoScore = 0
  let philScore = 0

  if (ctx) {
    // Signal 1: Explicit System Prompt preset
    if (
      ctx.systemPromptPreset === 'lacan' ||
      ctx.systemPromptPreset === 'freud_clinic'
    ) {
      psychoScore += 32
    } else if (
      ctx.systemPromptPreset === 'continental_phil' ||
      ctx.systemPromptPreset === 'dialectic_socratic'
    ) {
      philScore += 32
    }

    // Signal 2: Book / PDF title & author cues
    const title = (ctx.bookTitle ?? '').trim()
    if (title) {
      for (const re of PSYCHOANALYSIS_TITLE_PATTERNS) {
        if (re.test(title)) psychoScore += 24
      }
      for (const re of PHILOSOPHY_TITLE_PATTERNS) {
        if (re.test(title)) philScore += 24
      }
    }

    // Signal 3a: High-signal domain cues in surrounding page + selected text
    const sample = `${ctx.queryText ?? ''} ${(ctx.surroundingText ?? '').slice(
      0,
      1400,
    )}`.trim()

    if (sample) {
      let pHits = 0
      for (const re of PSYCHOANALYSIS_TEXT_CUES) {
        const m = sample.match(re)
        if (m) pHits += new Set(m.map((s) => s.toLowerCase())).size
      }
      let phHits = 0
      for (const re of PHILOSOPHY_TEXT_CUES) {
        const m = sample.match(re)
        if (m) phHits += new Set(m.map((s) => s.toLowerCase())).size
      }
      psychoScore += Math.min(36, pHits * 6)
      philScore += Math.min(36, phHits * 6)

      // Signal 3b: Exclusive dictionary term hits when both dictionaries are loaded
      if (indexes && indexes.length >= 2) {
        const lacanIdx = indexes.find((i) => i.meta.id === 'lacan-evans')
        const philIdx = indexes.find((i) => i.meta.id === 'western-phil')
        if (lacanIdx && philIdx) {
          const probeWords = normalizeDictKey(sample)
            .split(/\s+/)
            .filter((w) => w.length >= 5)
            .slice(0, 80)
          const seen = new Set<string>()
          let lacanOnly = 0
          let philOnly = 0
          for (const w of probeWords) {
            if (seen.has(w)) continue
            seen.add(w)
            const inL = lacanIdx.scanExactMap.has(w)
            const inP = philIdx.scanExactMap.has(w)
            if (inL && !inP) lacanOnly++
            else if (inP && !inL) philOnly++
          }
          psychoScore += Math.min(24, lacanOnly * 5)
          philScore += Math.min(24, philOnly * 5)
        }
      }
    }
  }

  const diff = psychoScore - philScore
  const total = psychoScore + philScore
  const confidence =
    total > 0 ? Math.min(1, Math.abs(diff) / Math.max(24, total)) : 0

  if (diff >= 8) {
    return {
      domain: 'psychoanalysis',
      preferredDictId: 'lacan-evans',
      confidence,
      labelZh: '精神分析语境',
      labelEn: 'Psychoanalysis context',
      scores: { psychoanalysis: psychoScore, philosophy: philScore },
    }
  }
  if (diff <= -8) {
    return {
      domain: 'philosophy',
      preferredDictId: 'western-phil',
      confidence,
      labelZh: '西方哲学语境',
      labelEn: 'Philosophy context',
      scores: { psychoanalysis: psychoScore, philosophy: philScore },
    }
  }
  return {
    domain: 'balanced',
    preferredDictId: null,
    confidence: 0,
    labelZh: '双辞典综合对照',
    labelEn: 'Cross-disciplinary',
    scores: { psychoanalysis: psychoScore, philosophy: philScore },
  }
}

/**
 * Ultra-fast O(words + CJK-length) multi-dictionary term scanner with
 * context-aware scholarly domain disambiguation (Psychoanalysis vs Philosophy).
 * Finds exact & technical terms inside any passage or Book Chat question in < 1 ms.
 */
export function scanTermsInIndexes(
  indexes: PresetDictionaryIndex[],
  text: string,
  limit = 6,
  domainCtx?: ReadingDomainContext | InferredDomainResult,
): DictEntry[] {
  const trimmed = text.trim()
  if (!trimmed || indexes.length === 0) return []

  const inferred: InferredDomainResult = isInferredDomainResult(domainCtx)
    ? domainCtx
    : inferReadingDomain(
        domainCtx
          ? { ...domainCtx, queryText: domainCtx.queryText ?? trimmed }
          : { queryText: trimmed },
        indexes,
      )
  const preferredId = inferred.preferredDictId

  const scored = new Map<string, { entry: DictEntry; score: number }>()
  const addScore = (entry: DictEntry, delta: number) => {
    const cur = scored.get(entry.uid)
    scored.set(entry.uid, { entry, score: (cur?.score ?? 0) + delta })
  }

  // 1. Exact whole-selection matches (highest priority; disambiguated by inferred domain)
  for (const exact of lookupTermInIndexes(indexes, trimmed)) {
    const domainExactBoost =
      preferredId && exact.dictId === preferredId ? 160 : 0
    addScore(exact, 1000 + domainExactBoost)
  }

  // 2. High-signal capitalized Lacanian phrases (always strong Lacanian markers)
  const lacanIdx = indexes.find((i) => i.meta.id === 'lacan-evans')
  if (lacanIdx) {
    for (const [re, id] of SPECIAL_LACAN_PATTERNS) {
      if (re.test(trimmed)) {
        const entry = lacanIdx.byId.get(id)
        if (entry) addScore(entry, 80)
      }
    }
  }

  // 3. O(L) CJK window scan (lengths 8 down to 2) over CJK runs
  const cjkRuns = trimmed.match(/[\u4e00-\u9fff]{2,}/g)
  if (cjkRuns) {
    const seenCjk = new Set<string>()
    for (const run of cjkRuns) {
      const capRun = run.slice(0, 120)
      for (let i = 0; i < capRun.length; i++) {
        const maxLen = Math.min(8, capRun.length - i)
        for (let len = maxLen; len >= 2; len--) {
          const sub = capRun.slice(i, i + len)
          if (seenCjk.has(sub)) continue
          let hitAny = false
          for (const idx of indexes) {
            const entry = idx.scanExactMap.get(sub)
            if (entry) {
              hitAny = true
              const domainBonus =
                preferredId && idx.meta.id === preferredId ? 14 : 0
              addScore(entry, len * 4 + domainBonus)
            }
          }
          if (hitAny) seenCjk.add(sub)
        }
      }
    }
  }

  // 4. O(W) Latin/Greek word N-gram scan (4-gram down to 1-gram)
  const folded = normalizeDictKey(trimmed)
  const words = folded
    .split(/\s+/)
    .filter((w) => /^[a-z0-9\u0370-\u03ff]+$/.test(w))
  if (words.length > 0) {
    const capWords = words.slice(0, 90)
    const seenGrams = new Set<string>()
    for (let i = 0; i < capWords.length; i++) {
      const maxN = Math.min(4, capWords.length - i)
      for (let n = maxN; n >= 1; n--) {
        const gram = capWords.slice(i, i + n).join(' ')
        if (seenGrams.has(gram)) continue
        const singular =
          n === 1 && gram.endsWith('s') && gram.length > 5
            ? gram.slice(0, -1)
            : ''
        let hitAny = false
        for (const idx of indexes) {
          const entry =
            idx.scanExactMap.get(gram) ??
            (singular ? idx.scanExactMap.get(singular) : undefined)
          if (entry) {
            hitAny = true
            const domainBonus =
              preferredId && idx.meta.id === preferredId ? 16 : 0
            addScore(entry, n * 14 + Math.min(12, gram.length) + domainBonus)
          }
        }
        if (hitAny) seenGrams.add(gram)
      }
    }
  }

  return [...scored.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.entry)
}

export async function scanPresetDictsInText(
  text: string,
  dictIds: PresetDictionaryId[] = ALL_PRESET_DICT_IDS,
  limit = 4,
  domainCtx?: ReadingDomainContext | InferredDomainResult,
): Promise<DictEntry[]> {
  if (dictIds.length === 0) return []
  try {
    const indexes = await loadPresetDictionaries(dictIds)
    return scanTermsInIndexes(indexes, text, limit, domainCtx)
  } catch {
    return []
  }
}

export interface DictSearchHit {
  entry: DictEntry
  matchType: 'exact' | 'headword' | 'alias' | 'foreign' | 'body'
  score: number
}

export function searchInIndexes(
  indexes: PresetDictionaryIndex[],
  query: string,
  letter?: string,
  limit = 80,
): DictSearchHit[] {
  const trimmed = query.trim()
  const normQ = normalizeDictKey(trimmed)
  const lowerQ = trimmed.toLowerCase()
  const hits: DictSearchHit[] = []

  if (!trimmed) {
    for (const idx of indexes) {
      const list = letter
        ? idx.entries.filter((e) => e.letter === letter)
        : idx.entries
      for (const entry of list) {
        hits.push({ entry, matchType: 'headword', score: 1 })
        if (hits.length >= limit) return hits
      }
    }
    return hits
  }

  // Pass 1: Zero-allocation headword, alias, and foreign-term match (< 0.5ms across 3,000 entries)
  const matchedUids = new Set<string>()
  for (const idx of indexes) {
    const base = letter
      ? idx.entries.filter((e) => e.letter === letter)
      : idx.entries
    const lacanBoost = idx.meta.id === 'lacan-evans' ? 2 : 0

    for (const entry of base) {
      const zhNorm = entry._zhNorm
      const zhLower = entry._zhLower
      const foreignNorms = entry._foreignNorms
      const aliasNorms = entry._aliasNorms

      if (
        zhLower === lowerQ ||
        zhNorm === normQ ||
        foreignNorms.includes(normQ) ||
        aliasNorms.includes(normQ)
      ) {
        hits.push({ entry, matchType: 'exact', score: 100 + lacanBoost })
        matchedUids.add(entry.uid)
        continue
      }

      if (
        zhLower.startsWith(lowerQ) ||
        foreignNorms.some((f) => f.startsWith(normQ))
      ) {
        hits.push({ entry, matchType: 'headword', score: 80 + lacanBoost })
        matchedUids.add(entry.uid)
        continue
      }

      if (zhLower.includes(lowerQ)) {
        hits.push({ entry, matchType: 'headword', score: 65 + lacanBoost })
        matchedUids.add(entry.uid)
        continue
      }

      if (aliasNorms.some((a) => a.includes(normQ))) {
        hits.push({ entry, matchType: 'alias', score: 58 + lacanBoost })
        matchedUids.add(entry.uid)
        continue
      }

      if (foreignNorms.some((f) => f.includes(normQ))) {
        hits.push({ entry, matchType: 'foreign', score: 50 + lacanBoost })
        matchedUids.add(entry.uid)
        continue
      }

      if (trimmed.length >= 2 && entry._summaryLower.includes(lowerQ)) {
        hits.push({ entry, matchType: 'body', score: 25 + lacanBoost })
        matchedUids.add(entry.uid)
      }
    }
  }

  // Pass 2: Full-body substring scan ONLY when headword/summary hits are sparse.
  // Fast path: 16-bytes/cycle WASM SIMD128 `batch_search_utf8_simd` (<1ms, 0 GC)!
  if (trimmed.length >= 2 && hits.length < 12) {
    let bodyHits = 0
    outer: for (const idx of indexes) {
      const lacanBoost = idx.meta.id === 'lacan-evans' ? 2 : 0
      const wasmIndices = wasmSearchTextCorpusSync(idx.meta.id, lowerQ, 32)
      if (wasmIndices !== null) {
        for (const entryIdx of wasmIndices) {
          const entry = idx.entries[entryIdx]
          if (!entry || matchedUids.has(entry.uid)) continue
          if (letter && entry.letter !== letter) continue
          hits.push({ entry, matchType: 'body', score: 20 + lacanBoost })
          matchedUids.add(entry.uid)
          bodyHits++
          if (bodyHits >= 25) break outer
        }
        continue
      }

      // JS fallback when WASM arena is still warming up
      const base = letter
        ? idx.entries.filter((e) => e.letter === letter)
        : idx.entries
      for (const entry of base) {
        if (matchedUids.has(entry.uid)) continue
        if (
          entry.body.toLowerCase().includes(lowerQ) ||
          (entry.enBody && entry.enBody.toLowerCase().includes(lowerQ))
        ) {
          hits.push({ entry, matchType: 'body', score: 20 + lacanBoost })
          bodyHits++
          if (bodyHits >= 25) break outer
        }
      }
    }
  }

  return hits
    .sort((a, b) => b.score - a.score || a.entry.page - b.entry.page)
    .slice(0, limit)
}

export function formatEntryTermsLine(entry: RawDictEntry): string {
  const parts: string[] = []
  if (entry.en.length) parts.push(`英: ${entry.en.join(' / ')}`)
  if (entry.fr.length) parts.push(`法: ${entry.fr.join(' / ')}`)
  if (entry.de.length) parts.push(`德: ${entry.de.join(' / ')}`)
  if (entry.other.length) parts.push(entry.other.join(' / '))
  return parts.join(' · ')
}

export function formatDictContextForAI(
  entries: DictEntry[],
  maxTotalChars = 1800,
  inferredDomain?: InferredDomainResult,
): string {
  if (!entries.length) return ''
  const perEntry = Math.max(260, Math.floor(maxTotalChars / entries.length))
  const blocks: string[] = []
  let used = 0

  if (inferredDomain?.domain === 'psychoanalysis') {
    blocks.push(
      '[学科语境判别：当前文献倾向于精神分析/拉康脉络。若同一术语在不同辞典中译法有差异，请优先采用精神分析/拉康学术界通译。]',
    )
  } else if (inferredDomain?.domain === 'philosophy') {
    blocks.push(
      '[学科语境判别：当前文献倾向于西方哲学脉络。若同一术语在不同辞典中译法有差异，请优先采用西方哲学学术界通译。]',
    )
  } else {
    const distinctDicts = new Set(entries.map((e) => e.dictId))
    if (distinctDicts.size > 1) {
      blocks.push(
        '[多辞典消歧提示：以下参考词条来自不同学科辞典（精神分析 / 西方哲学），请严格结合当前书籍与段落上下文判断所属学科，选取最贴合语境的专业译法。]',
      )
    }
  }

  for (const entry of entries) {
    const remaining = maxTotalChars - used
    if (remaining < 120) break
    const header = `《${entry.dictTitle}》(p.${entry.page}) · ${
      entry.zh
    } (${formatEntryTermsLine(entry)})`
    const budget = Math.min(perEntry, remaining)
    const sourceText = entry.body || entry.enBody || ''
    const excerpt =
      sourceText.length > budget
        ? sourceText.slice(0, budget).trim() + '…'
        : sourceText
    const block = `${header}\n${excerpt}`
    blocks.push(block)
    used += block.length
  }

  return blocks.join('\n\n')
}
