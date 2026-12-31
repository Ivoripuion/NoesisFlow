import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, '..')
const OUTPUT_PATH = path.join(
  APP_ROOT,
  'public',
  'dictionaries',
  'western-phil.json',
)

const BOOK_PAGE_OFFSET = 13
const START_PDF_PAGE = 14 // Book p.1 (A fortiori)
const END_PDF_PAGE = 1089 // Book p.1076 (Zero Method)

function normalizeFold(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim()
}

function slugify(s) {
  return normalizeFold(s)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function joinEnglishTokens(items) {
  if (!items.length) return ''
  let out = ''
  for (let i = 0; i < items.length; i++) {
    const str = items[i].str.trim()
    if (!str) continue
    if (!out) {
      out = str
      continue
    }
    if (/^[,.;:!?)\]]/.test(str) || /[(\[-]$/.test(out)) {
      out += str
    } else {
      out += ' ' + str
    }
  }
  return out
}

function joinChineseTokens(items) {
  if (!items.length) return ''
  let out = ''
  for (let i = 0; i < items.length; i++) {
    const str = items[i].str.trim()
    if (!str) continue
    if (!out) {
      out = str
      continue
    }
    const prev = out[out.length - 1]
    const cur = str[0]
    if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(cur)) {
      out += ' ' + str
    } else {
      out += str
    }
  }
  return out
}

function cleanEnglishParagraph(text) {
  return text
    .replace(/([A-Za-zÀ-ÿ])-\s+([a-zà-ÿ])/g, '$1$2')
    .replace(/\s+([,.;:!?)\]])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .replace(/[»«]/g, ',')
    .replace(/\s*・\s*/g, '. ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function cleanChineseParagraph(text) {
  return text
    .replace(/([）)\]”’"》」\u4e00-\u9fff])\s*[o°](?=\s|$|[\u4e00-\u9fff“（(])/g, '$1。')
    .replace(/\s+([，。；：！？、）》」』”’])/g, '$1')
    .replace(/([（《「『“‘])\s+/g, '$1')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/（（/g, '《')
    .replace(/））/g, '》')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function cleanZhHeadword(raw) {
  const aliases = []
  let s = raw
    .replace(/^[•·・\-—\s]+/, '')
    .replace(/[•·・\s。，,.]+$/, '')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .trim()

  // Extract inline alternate translations like `缘在〔或译“此在”〕` -> alias `此在`
  const altMatches = s.matchAll(
    /[〔（(\[]\s*(?:或译|又译|亦译|或称|又称|简称)[：:\s“"‘']*([^〕）)\]”"’']+)[”"’']*\s*[〕）)\]]/g,
  )
  for (const m of altMatches) {
    for (const part of m[1].split(/[、，,;/／]+/)) {
      const cleaned = part.replace(/[“"”‘'’\s]/g, '').trim()
      if (cleaned.length >= 2) aliases.push(cleaned)
    }
  }
  const baseZh = s
    .replace(
      /[〔（(\[]\s*(?:或译|又译|亦译|或称|又称|简称)[^〕）)\]]*[〕）)\]]/g,
      '',
    )
    .trim()
  if (baseZh && baseZh !== s) aliases.unshift(baseZh)

  return { zh: s, extraAliases: [...new Set(aliases)] }
}

function cleanEnHeadword(raw) {
  let s = raw
    .replace(/\s*[»«>]\s*/g, ', ')
    .replace(/\s*・\s*/g, ', ')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\.$/, '')
    .trim()

  // Extract inline `see ...` or `another name/expression/term for ...` or `German/Greek/Latin/French word/term for ...`
  let seeRef = ''
  let inlineNote = ''
  const redirectPatterns = [
    /[,;:]?\s*\bsee(?:\s+also)?\s+(.+)$/i,
    /[,;:]\s*(another\s+(?:name|expression|term|word)\s+for\s+(.+))$/i,
    /[,;:]\s*((?:German|French|Greek|Latin)\s+(?:word|term|expression)\s+for\s+(.+))$/i,
    /[,;:]\s*([A-Z][a-z]+(?:\s+and\s+[A-Z][a-z]+)?'s\s+term\s+for\s+(.+))$/i,
  ]
  for (let i = 0; i < redirectPatterns.length; i++) {
    const m = s.match(redirectPatterns[i])
    if (m) {
      if (i === 0) {
        seeRef = m[1].replace(/[.,;]+$/, '').trim()
      } else {
        inlineNote = m[1].trim()
        seeRef = m[2].replace(/[.,;]+$/, '').trim()
      }
      s = s.slice(0, m.index).replace(/[,;:\s]+$/, '').trim()
      break
    }
  }

  return { enTerm: s, seeRef, inlineNote }
}

function extractLetter(enTerm) {
  const m = enTerm
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .match(/[A-Za-z]/)
  return m ? m[0].toUpperCase() : ''
}

function isRunningHeader(y, vpHeight) {
  return y >= vpHeight - 62
}

async function main() {
  const pdfPath = process.argv[2] || process.env.WESTERN_PHIL_DICT_PDF
  if (!pdfPath) {
    console.error(
      'Usage: node scripts/build-western-phil-dict.mjs <path-to-western-philosophy-dictionary.pdf>\n' +
        'Or set WESTERN_PHIL_DICT_PDF environment variable.',
    )
    process.exit(1)
  }
  if (!fs.existsSync(pdfPath)) {
    console.error('Source PDF not found:', pdfPath)
    process.exit(1)
  }

  const pdfjsModuleUrl = pathToFileURL(
    path.join(
      APP_ROOT,
      'node_modules',
      'pdfjs-dist',
      'legacy',
      'build',
      'pdf.mjs',
    ),
  ).href
  const pdfjs = await import(pdfjsModuleUrl)
  const data = new Uint8Array(fs.readFileSync(pdfPath))

  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    standardFontDataUrl:
      pathToFileURL(
        path.join(APP_ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts'),
      ).href + '/',
    cMapUrl:
      pathToFileURL(path.join(APP_ROOT, 'public', 'pdfjs-cmaps')).href + '/',
    cMapPacked: true,
  })

  const doc = await loadingTask.promise
  const totalPages = Math.min(doc.numPages, END_PDF_PAGE)

  // Step 1: Parse every body page into paired left/right rows
  const allRows = []
  let currentSectionLetter = 'A'

  for (let p = START_PDF_PAGE; p <= totalPages; p++) {
    const page = await doc.getPage(p)
    const vp = page.getViewport({ scale: 1 })
    const tc = await page.getTextContent()
    const bookPage = p - BOOK_PAGE_OFFSET
    const mid = vp.width * 0.54

    const rawLines = []
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue
      const x = it.transform[4]
      const y = it.transform[5]
      if (isRunningHeader(y, vp.height)) continue
      const fs = Math.hypot(it.transform[0], it.transform[1])

      let line = rawLines.find((l) => Math.abs(l.y - y) <= 4.5)
      if (!line) {
        line = { y, L: [], R: [] }
        rawLines.push(line)
      }
      ;(x < mid ? line.L : line.R).push({ x, y, fs, str: it.str })
    }
    rawLines.sort((a, b) => b.y - a.y)
    if (!rawLines.length) continue

    // Compute flush-left margins for Left and Right columns on this page
    const lxSamples = []
    const rxSamples = []
    for (const l of rawLines) {
      l.L.sort((a, b) => a.x - b.x)
      l.R.sort((a, b) => a.x - b.x)
      if (l.L.length >= 2 && l.L[0].x < mid - 120) lxSamples.push(l.L[0].x)
      if (l.R.length >= 1 && l.R[0].x >= mid - 10) rxSamples.push(l.R[0].x)
    }
    lxSamples.sort((a, b) => a - b)
    rxSamples.sort((a, b) => a - b)
    const leftMargin = lxSamples[Math.floor(lxSamples.length * 0.2)] ?? 88
    const rightMargin = rxSamples[Math.floor(rxSamples.length * 0.2)] ?? 350

    let prevY = null
    let afterLetterBanner = false

    for (let i = 0; i < rawLines.length; i++) {
      const l = rawLines[i]
      l.L.sort((a, b) => a.x - b.x)
      l.R.sort((a, b) => a.x - b.x)

      let lt = joinEnglishTokens(l.L).trim()
      let rt = joinChineseTokens(l.R).trim()
      const lx = l.L[0]?.x ?? null
      const rx = l.R[0]?.x ?? null

      // Detect giant section letter banner (single centered A..Z)
      if (
        !rt &&
        /^[A-Za-z]$/.test(lt) &&
        lx !== null &&
        lx > vp.width * 0.35 &&
        lx < vp.width * 0.65
      ) {
        currentSectionLetter = lt.toUpperCase()
        afterLetterBanner = true
        prevY = l.y
        continue
      }

      // Recover rare OCR case where short Chinese headword leaked into end of Left column
      // e.g. `A this 这一个` when Right column is empty
      let mergedZhFromLeft = false
      if (!rt && lt && lx !== null && lx <= leftMargin + 8) {
        const leakMatch = lt.match(
          /^([A-Za-zÀ-ÿ0-9'’\-\/\s(),]+?)\s+([\u4e00-\u9fff][\u4e00-\u9fff/、（）()\s]{0,18})$/,
        )
        if (leakMatch) {
          lt = leakMatch[1].trim()
          rt = leakMatch[2].trim()
          mergedZhFromLeft = true
        }
      }

      const gap = prevY !== null ? prevY - l.y : 99
      prevY = l.y

      allRows.push({
        bookPage,
        sectionLetter: currentSectionLetter,
        y: l.y,
        gap,
        isPageTop: i === 0 || afterLetterBanner,
        afterLetterBanner,
        lx,
        rx: mergedZhFromLeft ? rightMargin : rx,
        leftMargin,
        rightMargin,
        lt,
        rt,
      })
      afterLetterBanner = false
    }
  }

  await loadingTask.destroy()

  // Step 2: Detect entry headword rows using geometric + indentation + alphabetical signals
  const entryStarts = []
  let lastLetterCode = 'A'.charCodeAt(0)

  const isRowIndented = (row) => {
    if (!row) return false
    const leftIndented = row.lx !== null && row.lx >= row.leftMargin + 11
    const rightIndented = row.rx !== null && row.rx >= row.rightMargin + 11
    return leftIndented || rightIndented
  }

  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i]
    const next = allRows[i + 1]
    const next2 = allRows[i + 2]

    if (!row.lt) continue

    const leftFlush = row.lx !== null && row.lx <= row.leftMargin + 8
    const rightFlush =
      row.rx !== null && row.rx <= row.rightMargin + 10 && row.rt.length > 0
    if (!leftFlush) continue

    // Candidate English headword must start with a letter matching current alphabetical progression
    const firstLetter = extractLetter(row.lt)
    if (!firstLetter) continue
    const code = firstLetter.charCodeAt(0)
    // Allow same letter or advancing 1 letter (and always allow current section letter)
    const letterValid =
      firstLetter === row.sectionLetter ||
      (code >= lastLetterCode && code <= lastLetterCode + 1)
    if (!letterValid) continue

    // Reject obvious sentence continuations
    const hasSeeRedirect =
      /\bsee\s+[A-Za-z]/i.test(row.lt) ||
      /,\s*(?:another\s+(?:name|expression|term|word)|(?:German|French|Greek|Latin)\s+(?:word|term))\s+for\b/i.test(
        row.lt,
      )
    const looksLikeSentence =
      /\.\s+[A-Z]/.test(row.lt) ||
      (/[a-z]{3,}\.$/.test(row.lt) && !hasSeeRedirect) ||
      row.lt.length > 72
    if (looksLikeSentence) continue

    // Chinese headword should be short (or empty only if wrapped onto next line)
    if (row.rt && row.rt.length > 28 && !hasSeeRedirect) continue
    if (row.rt && /[。！？]/.test(row.rt)) continue

    // Strong geometric confirmation:
    // 1. Clear vertical gap above (`gap >= 19`) OR right after a letter banner OR top-of-page with indented body right below!
    const hasBigGap = row.gap >= 19 || row.afterLetterBanner
    const nextIsIndentedBody =
      next &&
      (next.bookPage === row.bookPage ? next.gap <= 20 : true) &&
      isRowIndented(next)
    // Handle 2-line wrapped headwords where line i+1 continues the headword and line i+2 is indented
    const wrappedHeadword =
      next &&
      next.bookPage === row.bookPage &&
      next.gap <= 18 &&
      !isRowIndented(next) &&
      next.lt.length < 48 &&
      (!next.rt || next.rt.length < 18) &&
      !/[。！？]/.test(next.rt) &&
      next2 &&
      isRowIndented(next2)

    const isOneLineSeeEntry =
      hasSeeRedirect && (hasBigGap || row.isPageTop) && rightFlush

    const isConfirmedHeadword =
      isOneLineSeeEntry ||
      (rightFlush && hasBigGap && (nextIsIndentedBody || wrappedHeadword)) ||
      (rightFlush &&
        row.isPageTop &&
        nextIsIndentedBody &&
        row.lt.length <= 44 &&
        row.rt.length <= 18) ||
      (row.afterLetterBanner && (rightFlush || hasSeeRedirect))

    if (!isConfirmedHeadword) continue

    let headEndIdx = i
    let enRaw = row.lt
    let zhRaw = row.rt
    if (wrappedHeadword && !isOneLineSeeEntry) {
      headEndIdx = i + 1
      enRaw = (enRaw + ' ' + next.lt).trim()
      if (next.rt) zhRaw = (zhRaw + next.rt).trim()
    }

    lastLetterCode = Math.max(lastLetterCode, code)
    entryStarts.push({
      startIdx: i,
      headEndIdx,
      bookPage: row.bookPage,
      letter: firstLetter,
      enRaw,
      zhRaw,
    })
    i = headEndIdx
  }

  // Step 3: Build clean entries with both Chinese and English parallel bodies
  const entries = []
  const usedIds = new Set()

  for (let idx = 0; idx < entryStarts.length; idx++) {
    const cur = entryStarts[idx]
    const endIdx =
      idx + 1 < entryStarts.length
        ? entryStarts[idx + 1].startIdx
        : allRows.length

    const { enTerm, seeRef, inlineNote } = cleanEnHeadword(cur.enRaw)
    if (!enTerm) continue
    const { zh: cleanedZh, extraAliases } = cleanZhHeadword(cur.zhRaw)
    const zh = cleanedZh || enTerm

    const enParts = enTerm
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
    const zhParts = zh
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean)

    let id = slugify(enParts[0] || enTerm) || `phil-${cur.bookPage}-${idx}`
    if (usedIds.has(id)) {
      id = `${id}-${cur.bookPage}`
    }
    usedIds.add(id)

    const bodyRows = allRows.slice(cur.headEndIdx + 1, endIdx)

    // Reconstruct Chinese paragraphs (Right column)
    const zhParas = []
    let zhBuf = ''
    // Reconstruct English paragraphs (Left column)
    const enParas = []
    let enBuf = ''

    for (const r of bodyRows) {
      if (r.rt) {
        const isParaStart =
          r.rx !== null && r.rx >= r.rightMargin + 11 && zhBuf.length > 0
        if (isParaStart) {
          zhParas.push(cleanChineseParagraph(zhBuf))
          zhBuf = r.rt
        } else {
          zhBuf = zhBuf ? zhBuf + r.rt : r.rt
        }
      }
      if (r.lt) {
        const isParaStart =
          r.lx !== null && r.lx >= r.leftMargin + 11 && enBuf.length > 0
        if (isParaStart) {
          enParas.push(cleanEnglishParagraph(enBuf))
          enBuf = r.lt
        } else if (!enBuf) {
          enBuf = r.lt
        } else if (enBuf.endsWith('-')) {
          enBuf += r.lt
        } else {
          enBuf += ' ' + r.lt
        }
      }
    }
    if (zhBuf) zhParas.push(cleanChineseParagraph(zhBuf))
    if (enBuf) enParas.push(cleanEnglishParagraph(enBuf))

    const body =
      zhParas.filter(Boolean).join('\n\n') ||
      (seeRef ? `参见：${seeRef}` : '')
    const enBody =
      enParas.filter(Boolean).join('\n\n') ||
      (inlineNote ? `${inlineNote}.` : seeRef ? `See ${seeRef}.` : '')

    // Concise summary from Chinese lead sentence (fallback to English)
    const lead = zhParas[0] || enParas[0] || (seeRef ? `参见：${seeRef}` : '')
    let summary = lead
    if (summary.length > 150) {
      const dot = summary.indexOf('。', 55)
      summary =
        dot > 0 && dot <= 170 ? summary.slice(0, dot + 1) : summary.slice(0, 145) + '…'
    }

    // Extract original language terms from lead `[Greek: ...]` / `[Latin: ...]` / `[German: ...]` / `[French: ...]`
    const fr = []
    const de = []
    const other = []
    const etyMatch = enBody.match(
      /^\[(?:German|French|Latin|Greek)\s*[:：]\s*([^\].,;]{2,40})/i,
    )
    if (etyMatch) {
      const prefix = etyMatch[0].slice(1).toLowerCase()
      const term = etyMatch[1].trim()
      if (prefix.startsWith('german')) de.push(term)
      else if (prefix.startsWith('french')) fr.push(term)
      else other.push(term)
    }

    const aliases = [
      ...new Set([...zhParts.slice(1), ...extraAliases].filter((a) => a && a !== zh)),
    ]
    if (/^aufheben$/i.test(enTerm) && !de.includes('Aufhebung')) {
      de.push('Aufhebung')
    }

    entries.push({
      id,
      letter: cur.letter,
      zh,
      aliases,
      en: enParts,
      fr,
      de,
      other,
      page: cur.bookPage,
      summary,
      body,
      enBody,
      seeAlso: seeRef ? [seeRef] : [],
    })
  }

  // Step 4: Resolve `seeAlso` references to real entry IDs
  const normToId = new Map()
  for (const e of entries) {
    for (const key of [e.id, ...e.en, e.zh, ...e.aliases]) {
      const n = normalizeFold(key)
      if (n && !normToId.has(n)) normToId.set(n, e.id)
    }
  }

  let resolvedRefs = 0
  for (const e of entries) {
    const refs = new Set()
    // From explicit headword `see ...`
    for (const rawRef of e.seeAlso) {
      for (const part of rawRef.split(/\s*[;,]\s*|\s+and\s+/i)) {
        const targetId = normToId.get(normalizeFold(part))
        if (targetId && targetId !== e.id) refs.add(targetId)
      }
    }
    // From inline `(see ...)` / `See also ...` inside English body
    const inlineMatches = e.enBody.matchAll(
      /\bsee(?:\s+also)?\s+([A-Za-z][A-Za-z\s'-]{2,36})/gi,
    )
    for (const m of inlineMatches) {
      const candidate = m[1].replace(/\s+(in|on|for|and|or|of)$/i, '').trim()
      const targetId = normToId.get(normalizeFold(candidate))
      if (targetId && targetId !== e.id) refs.add(targetId)
    }
    e.seeAlso = [...refs].slice(0, 10)
    resolvedRefs += e.seeAlso.length
  }

  const payload = {
    id: 'western-phil',
    title: '西方哲学英汉对照辞典',
    subtitle: 'Dictionary of Western Philosophy: English-Chinese',
    author: '尼古拉斯·布宁 (Nicholas Bunnin) · 余纪元 编著',
    version: 1,
    entryCount: entries.length,
    entries,
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true })
  const json = JSON.stringify(payload)
  fs.writeFileSync(OUTPUT_PATH, json, 'utf8')

  const letterCounts = {}
  for (const e of entries) {
    letterCounts[e.letter] = (letterCounts[e.letter] || 0) + 1
  }
  console.log(
    `Built ${OUTPUT_PATH}: ${entries.length} entries, ${resolvedRefs} cross-refs, ${(json.length / 1024 / 1024).toFixed(2)} MB`,
  )
  console.log(
    'Letters:',
    Object.entries(letterCounts)
      .map(([k, v]) => `${k}:${v}`)
      .join(' '),
  )

  const spotChecks = [
    'a priori',
    'absolutism',
    'aufhebung',
    'categorical imperative',
    'dasein',
    'deconstruction',
    'dialectic',
    'intentionality',
    'ontology',
    'phenomenology',
    'thing-in-itself',
    'will to power',
    "zeno's paradoxes",
    'zero method',
  ]
  for (const q of spotChecks) {
    const id = normToId.get(normalizeFold(q))
    const e = id ? entries.find((x) => x.id === id) : null
    if (!e) {
      console.log('  [MISS]', q)
    } else {
      console.log(
        `  [OK] p.${e.page} | ${e.en.join('/')} | ${e.zh} | zhLen=${e.body.length} enLen=${e.enBody.length} refs=${e.seeAlso.length}`,
      )
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
