import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, '..')
const OUTPUT_PATH = path.join(
  APP_ROOT,
  'public',
  'dictionaries',
  'lacan-evans.json',
)

const BOOK_PAGE_OFFSET = 36
const START_PDF_PAGE = 39 // Book p.3 (缺位 / absence)
const END_PDF_PAGE = 456 // Book p.420 (end of 女人 / woman)
const INDEX_START_PDF_PAGE = 476 // Book p.440 (术语索引)
const INDEX_END_PDF_PAGE = 480 // Book p.444

// Verified OCR corrections for entry headwords (keyed by book page)
const HEADWORD_PAGE_FIXES = {
  113: { 'C 因素': 'c因素', 'c 因素': 'c因素' },
  149: { 瘴症: '癔症', 魔症: '癔症' },
  237: { '*': '需要' },
  245: { '*': '对象小a' },
}

// Verified OCR corrections for foreign-language terms in entry headers
const FOREIGN_TERM_FIXES = [
  [/\bafTcct\b/g, 'affect'],
  [/\bintrqjection\b/gi, 'introjection'],
  [/\bIntrqjektion\b/g, 'Introjektion'],
  [/\bPrqjektion\b/g, 'Projektion'],
  [/\bcontertransference\b/gi, 'countertransference'],
  [/\bcontre-\s*transfert\b/gi, 'contre-transfert'],
  [/\bName-\s*of-\s*the-\s*Father\b/g, 'Name-of-the-Father'],
  [/\bGcstcdt\b/g, 'Gestalt'],
  [/\bschône\b/g, 'schöne'],
  [/\bÔdipuskomplex\b/g, 'Ödipuskomplex'],
  [/\bRealitâtsprinzip\b/g, 'Realitätsprinzip'],
  [/\bVerdrângung\b/g, 'Verdrängung'],
  [/\bdas\s*Unbewu\|3te\b/g, 'das Unbewußte'],
  [/\bdasUnbewu\|3te\b/g, 'das Unbewußte'],
  [/\br&l\b/g, 'réel'],
  [/\bs\s*可\s*et\s+supposé\s+savoir\b/g, 'sujet supposé savoir'],
  [/\bsexual\s+difïerence\b/gi, 'sexual difference'],
  [/\bpassage\s+à\s+1\s*'\s*act\b/gi, "passage à l'acte"],
  [/\bdésir\s+de\s+1\s*'\s*analyste\b/gi, "désir de l'analyste"],
  [/\bcomplexe\s+d\s*'\s*Œdipe\b/gi, "complexe d'Œdipe"],
  [/\bfin\s+d\s*'\s*analyse\b/gi, "fin d'analyse"],
  [
    /\bthéorie\s+du\s+relation\s+d\s*'\s*objet\b/gi,
    "théorie de la relation d'objet",
  ],
  [/\bFreud\s*,\s*return\s+to\b/g, 'Freud, return to'],
  [/\bFreud\s*,\s*retour\s+à\b/g, 'Freud, retour à'],
  [/\bHystérie\b(?=\s*$)/g, 'Hysterie'],
]

// Curated scholarly translation aliases used across Chinese/English/French
// Lacanian & Žižekian literature (keyed by canonical Chinese headword)
const CURATED_ALIASES = {
  缺位: ['不在场', '缺席'],
  行动搬演: ['付诸行动', '见诸行动', '演现'],
  行动宣泄: ['过渡到行动', '通道行动', '行动过渡'],
  侵凌性: ['攻击性', '侵略性'],
  异化: ['疏离'],
  分析者: ['受分析者', '分析主体'],
  消失: ['隐没', '褪色', 'fading'],
  肯定: ['原初肯定', '首肯', 'affirmation'],
  博洛米结: ['波罗米结', '博罗米安结', '博罗梅奥结', '三环结'],
  阉割情结: ['阉割', '阉割焦虑', '象征阉割', 'castration'],
  我思: ['笛卡尔我思', 'cogito ergo sum'],
  反转移: ['反移情'],
  死亡冲动: ['死亡驱力', '死驱力', '死本能', 'Thanatos'],
  要求: ['请求', '需求'],
  分析家的欲望: ['分析师的欲望'],
  拒认: ['否弃', '否认机制'],
  冲动: ['驱力', '欲力'],
  能述: ['陈述行为', '述说行为', '宣说'],
  外心性: ['外密性', '外在亲密性', '外在核心'],
  幻想: ['基本幻想', '幽灵', 'phantasy', 'fundamental fantasy'],
  排除: ['除权', '排斥', '拒斥', '弃绝', '除权作用'],
  碎裂的身体: ['支离破碎的身体', '破碎身体', 'corps morcele'],
  目光: ['凝视'],
  欲望图解: ['欲望图示', '欲望图表'],
  癔症: ['歇斯底里', '歇斯底里症'],
  它: ['本我', '它我'],
  认同: ['单一特征', '一元特征', 'trait unaire', 'unary trait'],
  想象界: ['想象秩序', '想象域', 'the Imaginary'],
  享乐: ['原乐', '爽痛', '至乐', '快感', '剩余享乐', 'plus-de-jouir'],
  认识: ['知识', '认知', '知'],
  缺失: ['匮乏', '缺乏', '存在的缺失', 'manque-à-être'],
  字符: ['字母', '信件', '文字'],
  数元: ['数学型', '数学式', '数素'],
  误认: ['错认', '误识', 'meconnaissance'],
  镜子阶段: ['镜像阶段'],
  莫比乌斯带: ['麦比乌斯带', 'Möbius strip'],
  父亲的名义: ['父之名', '父亲之名', '父名', 'Nom-du-Père', 'Name of the Father'],
  对象小a: [
    '小客体a',
    '客体小a',
    '对象a',
    '客体a',
    '小a',
    'objet a',
    'object a',
    'object little a',
    'objet petit a',
  ],
  强迫型神经症: ['强迫症', '强迫神经症'],
  俄狄浦斯情结: ['俄狄浦斯', '恋母情结', 'Oedipus'],
  小他者: ['大他者', '他者', '大他', '小他', 'big Other', 'little other'],
  偏执狂: ['妄想狂'],
  通过: ['通行', '穿越'],
  父性隐喻: ['父亲隐喻'],
  性倒错: ['倒错', '性变态'],
  阳具: ['菲勒斯', '法勒斯', '大阳具'],
  结扣点: [
    '缝合点',
    '绗缝点',
    '锚定点',
    '针脚点',
    'quilting point',
    'button tie',
    'anchoring point',
  ],
  实在界: ['真实界', '实在秩序', '实在域', 'the Real'],
  压抑: ['抑制', '原初压抑'],
  阻抗: ['抵抗'],
  L图式: ['L 图式', '图式L', 'Schema L'],
  假相: ['拟象', '表象', '似象'],
  性别差异: ['性差异', '性化', 'sexuation'],
  性别关系: ['性关系'],
  能指: ['意符', '主能指', '主人能指', 'master signifier', 'S1', 'S2'],
  所指: ['意指内容'],
  能指链条: ['能指链'],
  圣状: ['圣征', '症候'],
  分裂: ['划杠主体', '分裂主体', 'barred subject', '$'],
  假设知道的主体: ['被假定知道的主体', '被假设知道的主体', 'S.S.S.', 'SSS'],
  象征界: ['符号界', '象征秩序', '象征域', 'the Symbolic'],
  原物: ['大写之物', '物自体', '大物', 'das Ding', 'the Thing'],
  转移: ['移情'],
  无意识: ['潜意识'],
  女人: ['女性', '拉康女性公式', 'La Femme'],
}

function normalizeSlashTitle(raw) {
  return raw
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanHeadword(raw, bookPage) {
  const fixMap = HEADWORD_PAGE_FIXES[bookPage]
  if (fixMap) {
    if (fixMap['*']) return fixMap['*']
    for (const [bad, good] of Object.entries(fixMap)) {
      if (raw.includes(bad)) return good
    }
  }

  let s = raw
    // Strip leading/trailing marginal page numbers or OCR footnote markers
    .replace(/^\d{1,3}\s+/, '')
    .replace(/\s+[I|]\s*\d{1,3}$/, '')
    .replace(/\s*\d{1,3}\s*[。.]?$/, '')
    .replace(/[①②③④⑤⑥⑦⑧⑨⑩®]+/g, '')
    .replace(/[。，,:：;；"“”'‘’]+$/g, '')
    .trim()

  // Fix spaces between CJK characters (except around `L` / `c` / `/`)
  s = s.replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
  s = s.replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
  s = normalizeSlashTitle(s)
  return s
}

function cleanForeignLine(raw, zhTitle) {
  let s = raw
    .replace(/^[（(]\s*/, '')
    .replace(/\s*[）)]\s*[①②③④⑤\d]*\s*$/, '')
    .replace(/\s*[①②③④⑤]\s*$/, '')
    .replace(/\s+[13]\s*$/, '')
    .replace(/\s*["”^。.]\s*$/, '')
    .trim()

  for (const [re, rep] of FOREIGN_TERM_FIXES) {
    s = s.replace(re, rep)
  }

  // Specific fix for `id` French term `ça` OCR'd as `ga`
  if (zhTitle.startsWith('它')) {
    s = s.replace(/法\s*[:：]\s*ga\b/i, '法: ça')
  }

  return s
}

function parseLanguageTags(langText) {
  const result = { en: [], fr: [], de: [], other: [] }
  // Split on language prefixes: 英 / 法 / 德 / 拉 / 希
  const normalized = langText
    .replace(/；/g, ';')
    .replace(/：/g, ':')
    .replace(
      /(^|;\s*)(英|法|德|拉|希)\s*(?=[A-Za-zÀ-ÿŒœÆæßα-ωΑ-Ω])/g,
      '$1$2: ',
    )

  const regex =
    /(英|法|德|拉|希)\s*:\s*([^;]+?)(?=(?:\s*;\s*(?:英|法|德|拉|希)\s*:)|$)/g
  let match
  while ((match = regex.exec(normalized)) !== null) {
    const lang = match[1]
    const rawVal = match[2]
      .replace(/\s*;\s*$/, '')
      .replace(/[①②③④⑤^"”®]+/g, '')
      .replace(/\s+\d$/, '')
      .replace(/\s*［[^］]*］/g, '')
      .replace(/\s*\[[^\]]*\]/g, '')
      .trim()

    if (!rawVal) continue

    // Split multiple terms by `/` or `,` (except `, return to` / `, retour à`)
    const parts = /,\s*(return to|retour à)/i.test(rawVal)
      ? [rawVal]
      : rawVal
          .split(/\s*[/,]\s*/)
          .map((p) => p.replace(/\s+/g, ' ').trim())
          .filter((p) => p.length > 0)

    const bucket =
      lang === '英'
        ? result.en
        : lang === '法'
        ? result.fr
        : lang === '德'
        ? result.de
        : result.other

    for (const p of parts) {
      if (!bucket.includes(p)) bucket.push(p)
    }
  }
  return result
}

function slugify(str) {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function joinTokensToLine(items) {
  if (!items.length) return ''
  let out = ''
  for (let i = 0; i < items.length; i++) {
    const cur = items[i]
    const str = cur.str.trim()
    if (!str) continue
    if (!out) {
      out = str
      continue
    }
    const prevChar = out[out.length - 1]
    const curChar = str[0]
    const prevIsCjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(prevChar)
    const curIsCjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(curChar)
    const noSpaceBefore = /^[,.;:!?)\]】》」』”’、，。；：！？）]/.test(str)
    const noSpaceAfter = /[(\[【《「『“‘—-]$/.test(out)

    if ((prevIsCjk && curIsCjk) || noSpaceBefore || noSpaceAfter) {
      out += str
    } else if (prevIsCjk || curIsCjk) {
      // Keep clean spacing around ASCII inside CJK only where helpful
      out += /[A-Za-z0-9]/.test(prevChar) && /[A-Za-z0-9]/.test(curChar)
        ? ' ' + str
        : str
    } else {
      out += ' ' + str
    }
  }
  return out
}

function cleanBodyParagraph(text) {
  let s = text
    // Join hyphenated English/French words split across lines
    .replace(/([A-Za-zÀ-ÿ])-\s+([a-zà-ÿ])/g, '$1$2')
    // Common OCR fullstop `o` or `°` after closing brackets/quotes/Chinese
    .replace(/([）)\]”’"》」\u4e00-\u9fff])\s*[o°](?=\s|$|[\u4e00-\u9fff“（(])/g, '$1。')
    // Normalize stray spaces around CJK punctuation
    .replace(/\s+([，。；：！？、）》」』”’])/g, '$1')
    .replace(/([（《「『“‘])\s+/g, '$1')
    // Clean OCR space between CJK characters
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    // Normalize multiple spaces
    .replace(/[ \t]{2,}/g, ' ')
    .trim()

  for (const [re, rep] of FOREIGN_TERM_FIXES) {
    s = s.replace(re, rep)
  }
  return s
}

function isRunningHeaderLine(text, y, maxY) {
  if (y < maxY - 26) return false
  if (/拉康精神分析介绍性辞典/.test(text)) return true
  if (/^[A-Z]\s*\d{1,3}$/.test(text)) return true
  if (/^\d{1,3}\s*[A-Z]?$/.test(text)) return true
  if (/^[A-Za-z]$/.test(text)) return true
  return false
}

function isLanguageHeaderLine(text, prevText) {
  // Must start with optional `(` + lang marker + colon (or space/adjacent for `英letter`) + Latin/Greek
  if (
    !/^[（(]?\s*(英|法|德|拉|希)\s*([:：]\s*|\s*)[A-Za-zÀ-ÿŒœÆæßα-ωΑ-Ω]/.test(
      text,
    )
  ) {
    return false
  }
  // If colon is omitted (OCR glitch like `英letter`), require semicolon + second language tag to avoid prose false positives
  if (
    !/^[（(]?\s*(英|法|德|拉|希)\s*[:：]/.test(text) &&
    !/[;；]\s*(英|法|德|拉|希)\s*[:：]/.test(text)
  ) {
    return false
  }
  // Reject inline body prose that happens to wrap right at `(英: ...)`
  if (text.length > 115) return false
  // Strip known Chinese tags/bracket labels like `英:` `[动词]` `[名词]` and verify almost no Chinese prose remains
  const stripped = text
    .replace(/(英|法|德|拉|希)\s*[:：]?/g, '')
    .replace(/[［\[][动名形副]词[］\]]/g, '')
    .replace(/可/g, '') // `s 可 et` OCR glitch on p.371
  const cjkCount = (stripped.match(/[\u4e00-\u9fff]/g) || []).length
  if (cjkCount > 2) return false

  // Reject if previous line looks like a running prose sentence rather than a headword
  if (prevText) {
    if (prevText.length > 26 && !/国际精神分析协会/.test(prevText)) return false
    if (/[，。；：、！？（(]$/.test(prevText) && !/焦虑\s*1\s*。/.test(prevText))
      return false
  }
  return true
}

function isLanguageContinuationLine(text) {
  if (text.length > 75) return false
  return /^[（(]?\s*(英|法|德|拉|希)\s*[:：]\s*[A-Za-zÀ-ÿŒœÆæß]/.test(text)
}

async function extractPages(doc) {
  const pages = []

  for (let p = START_PDF_PAGE; p <= END_PDF_PAGE; p++) {
    const page = await doc.getPage(p)
    const vp = page.getViewport({ scale: 1 })
    const tc = await page.getTextContent()
    const bookPage = p - BOOK_PAGE_OFFSET
    const isEvenBookPage = bookPage % 2 === 0

    // Group items by y
    const rawLines = []
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue
      const x = it.transform[4]
      const y = it.transform[5]
      const fs = Math.hypot(it.transform[0], it.transform[1])
      let line = rawLines.find((l) => Math.abs(l.y - y) <= 4.5)
      if (!line) {
        line = { y, items: [] }
        rawLines.push(line)
      }
      line.items.push({ x, y, fs, str: it.str })
    }
    rawLines.sort((a, b) => b.y - a.y)
    if (!rawLines.length) continue

    const maxY = rawLines[0].y

    // Determine main text body left/right bounds from median x of non-header lines
    const bodyLeftCandidates = []
    const bodyRightCandidates = []
    for (const l of rawLines) {
      l.items.sort((a, b) => a.x - b.x)
      const joined = joinTokensToLine(l.items)
      if (isRunningHeaderLine(joined, l.y, maxY)) continue
      if (l.items.length >= 2) {
        bodyLeftCandidates.push(l.items[0].x)
        const last = l.items[l.items.length - 1]
        bodyRightCandidates.push(last.x)
      }
    }
    bodyLeftCandidates.sort((a, b) => a - b)
    bodyRightCandidates.sort((a, b) => a - b)
    const mainLeft =
      bodyLeftCandidates[Math.floor(bodyLeftCandidates.length * 0.25)] ??
      (isEvenBookPage ? 64 : 38)
    const mainRight =
      bodyRightCandidates[Math.floor(bodyRightCandidates.length * 0.85)] ??
      vp.width - 40

    const lines = []
    const footnotes = []
    let inFootnotes = false

    for (let idx = 0; idx < rawLines.length; idx++) {
      const l = rawLines[idx]
      l.items.sort((a, b) => a.x - b.x)

      // Strip marginal English edition page numbers on outer edge
      const filteredItems = l.items.filter((it, itemIdx) => {
        const s = it.str.trim()
        if (!/^(\d{1,3}|[1I]\s*[。.]|\d{1,3}\s*[。.])$/.test(s)) return true
        // Left margin on even book pages (or occasionally odd)
        if (itemIdx === 0 && it.x < mainLeft - 11) return false
        // Right margin on odd book pages
        if (itemIdx === l.items.length - 1 && it.x > mainRight + 14) return false
        return true
      })
      if (!filteredItems.length) continue

      const text = joinTokensToLine(filteredItems).trim()
      if (!text) continue

      // Skip running header
      if (idx === 0 && isRunningHeaderLine(text, l.y, maxY)) continue
      // Skip giant section letter pages (single A..W)
      if (/^[A-Z]$/.test(text) && filteredItems[0].fs > 22) continue

      const avgFs =
        filteredItems.reduce((sum, it) => sum + it.fs, 0) / filteredItems.length
      const firstX = filteredItems[0].x
      const isBottomRegion = l.y < vp.height * 0.32

      // Detect page-bottom footnotes (`① ...` in smaller font)
      if (
        isBottomRegion &&
        (/^[①②③④⑤⑥⑦⑧⑨⑩]/.test(text) ||
          (inFootnotes && avgFs < 10.2) ||
          (avgFs < 8.8 && /^[①②③④⑤]/.test(text)))
      ) {
        inFootnotes = true
        footnotes.push(text)
        continue
      }
      if (inFootnotes && isBottomRegion && avgFs < 9.5) {
        footnotes.push(text)
        continue
      }

      lines.push({
        bookPage,
        pdfPage: p,
        y: l.y,
        x: firstX,
        mainLeft,
        fs: avgFs,
        text,
      })
    }

    pages.push({ bookPage, pdfPage: p, lines, footnotes })
  }

  return pages
}

async function parseBackIndexAliases(doc) {
  const redirects = [] // { aliasZh, aliasForeign, targetHint }
  for (let p = INDEX_START_PDF_PAGE; p <= INDEX_END_PDF_PAGE; p++) {
    const page = await doc.getPage(p)
    const vp = page.getViewport({ scale: 1 })
    const tc = await page.getTextContent()
    const mid = vp.width / 2

    for (const side of ['L', 'R']) {
      const colLines = []
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue
        const x = it.transform[4]
        if (side === 'L' && x >= mid) continue
        if (side === 'R' && x < mid) continue
        const y = it.transform[5]
        let line = colLines.find((l) => Math.abs(l.y - y) <= 4.5)
        if (!line) {
          line = { y, items: [] }
          colLines.push(line)
        }
        line.items.push({ x, str: it.str })
      }
      colLines.sort((a, b) => b.y - a.y)
      const colTexts = colLines.map((l) => {
        l.items.sort((a, b) => a.x - b.x)
        return { x: l.items[0].x, text: joinTokensToLine(l.items) }
      })

      // Merge wrapped index lines (indented continuation lines)
      const minX = Math.min(...colTexts.map((t) => t.x), 999)
      const merged = []
      for (const row of colTexts) {
        if (/^术语索引/.test(row.text)) continue
        if (merged.length > 0 && row.x > minX + 8) {
          merged[merged.length - 1] += ' ' + row.text
        } else {
          merged.push(row.text)
        }
      }

      for (const line of merged) {
        // Format: `大写之物 das Ding ； 见原物 / 大写之物 Thing`
        const m = line.match(/^([^；;]+?)[；;]\s*见\s*(.+)$/)
        if (!m) continue
        const left = m[1].trim()
        const right = m[2].trim()
        // Split Chinese prefix & foreign suffix on left
        const lm = left.match(/^([\u4e00-\u9fff/、\s]+?)\s+([A-Za-zÀ-ÿ].*)$/)
        const aliasZh = lm
          ? lm[1].replace(/\s+/g, '').trim()
          : left.replace(/\s+/g, '').trim()
        const aliasForeign = lm ? lm[2].replace(/\s+/g, ' ').trim() : ''
        redirects.push({ aliasZh, aliasForeign, targetHint: right })
      }
    }
  }
  return redirects
}

function buildEntriesFromPages(pages) {
  // Flatten lines while preserving page breaks & footnote attachment per page
  const flatLines = []
  const pageFootnotes = new Map()
  for (const page of pages) {
    if (page.footnotes.length) {
      pageFootnotes.set(page.bookPage, page.footnotes)
    }
    for (let i = 0; i < page.lines.length; i++) {
      flatLines.push({
        ...page.lines[i],
        prevGap: i > 0 ? page.lines[i - 1].y - page.lines[i].y : 0,
      })
    }
  }

  // Locate entry start indices
  const markers = []
  for (let i = 0; i < flatLines.length; i++) {
    const cur = flatLines[i]
    const prev = i > 0 ? flatLines[i - 1] : null
    if (
      prev &&
      isLanguageHeaderLine(cur.text, prev.text) &&
      !isLanguageHeaderLine(prev.text, i > 1 ? flatLines[i - 2].text : '')
    ) {
      // Check if next line is a continuation of the language header (e.g. `德: ...`)
      let langEndIdx = i
      let combinedLang = cur.text
      if (
        i + 1 < flatLines.length &&
        isLanguageContinuationLine(flatLines[i + 1].text)
      ) {
        langEndIdx = i + 1
        combinedLang += ' ; ' + flatLines[i + 1].text
      }
      markers.push({
        titleIdx: i - 1,
        langStartIdx: i,
        langEndIdx,
        bookPage: prev.bookPage,
        rawTitle: prev.text,
        rawLang: combinedLang,
      })
      i = langEndIdx
    }
  }

  const entries = []
  const usedIds = new Set()

  for (let m = 0; m < markers.length; m++) {
    const cur = markers[m]
    const nextTitleIdx =
      m + 1 < markers.length ? markers[m + 1].titleIdx : flatLines.length

    const zh = cleanHeadword(cur.rawTitle, cur.bookPage)
    const cleanedLang = cleanForeignLine(cur.rawLang, zh)
    const langs = parseLanguageTags(cleanedLang)

    const primaryLatin =
      langs.en[0] || langs.fr[0] || langs.de[0] || langs.other[0] || zh
    let id = slugify(primaryLatin) || `term-${cur.bookPage}`
    if (usedIds.has(id)) {
      id = `${id}-${cur.bookPage}`
    }
    usedIds.add(id)

    const letterMatch = primaryLatin
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .match(/[A-Za-z]/)
    const letter = letterMatch ? letterMatch[0].toUpperCase() : '#'

    // Reconstruct body paragraphs
    const bodyLines = flatLines.slice(cur.langEndIdx + 1, nextTitleIdx)
    const paragraphs = []
    let buf = ''
    const touchedPages = new Set([cur.bookPage])

    for (let j = 0; j < bodyLines.length; j++) {
      const line = bodyLines[j]
      touchedPages.add(line.bookPage)
      const isIndented = line.x >= line.mainLeft + 13
      const isBigGap = line.prevGap >= 25
      const isNumberedStart = /^[（(]\s*\d+\s*[）)]/.test(line.text)

      if (buf && (isIndented || isBigGap || isNumberedStart)) {
        paragraphs.push(cleanBodyParagraph(buf))
        buf = line.text
      } else if (!buf) {
        buf = line.text
      } else {
        // Join line to current paragraph
        const lastCh = buf[buf.length - 1]
        const firstCh = line.text[0]
        if (lastCh === '-') {
          buf += line.text
        } else if (
          /[A-Za-z0-9]/.test(lastCh) &&
          /[A-Za-z0-9]/.test(firstCh)
        ) {
          buf += ' ' + line.text
        } else {
          buf += line.text
        }
      }
    }
    if (buf) paragraphs.push(cleanBodyParagraph(buf))

    // Append brief footnote notes if present on pages exclusively inside this entry
    const entryNotes = []
    for (const pg of touchedPages) {
      const notes = pageFootnotes.get(pg)
      if (!notes) continue
      // Only attach notes that are referenced by a circled numeral in this entry's title or body
      const fullText = zh + ' ' + cleanedLang + ' ' + paragraphs.join(' ')
      const joinedNotes = cleanBodyParagraph(notes.join(' '))
      const markersInText = fullText.match(/[①②③④⑤]/g) || []
      if (markersInText.some((mk) => joinedNotes.includes(mk))) {
        entryNotes.push(joinedNotes)
      }
    }

    const body = [
      ...paragraphs.filter(Boolean),
      ...entryNotes.map((n) => `【注】${n}`),
    ].join('\n\n')

    // Build concise summary (first ~160 chars of first paragraph)
    const firstPara = paragraphs[0] || ''
    let summary = firstPara
    if (summary.length > 180) {
      const sentenceEnd = summary.indexOf('。', 70)
      summary =
        sentenceEnd > 0 && sentenceEnd <= 200
          ? summary.slice(0, sentenceEnd + 1)
          : summary.slice(0, 175) + '…'
    }

    // Build aliases from slash variants + curated translation map
    const zhParts = zh
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
    const aliasSet = new Set(zhParts.slice(1))
    const primaryZh = zhParts[0] || zh
    for (const key of [zh, primaryZh]) {
      const curated = CURATED_ALIASES[key]
      if (curated) {
        for (const a of curated) aliasSet.add(a)
      }
    }
    // Remove exact duplicate of full zh title
    aliasSet.delete(zh)

    entries.push({
      id,
      letter,
      zh,
      aliases: [...aliasSet],
      en: langs.en,
      fr: langs.fr,
      de: langs.de,
      other: langs.other,
      page: cur.bookPage,
      summary,
      body,
      seeAlso: [],
    })
  }

  return entries
}

function attachCrossReferencesAndIndexAliases(entries, redirects) {
  // Build lookup map from normalized English/French/Chinese terms -> entry id
  const termToId = new Map()
  const addKey = (k, id) => {
    const norm = k
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
      .trim()
    if (norm && !termToId.has(norm)) termToId.set(norm, id)
  }

  for (const e of entries) {
    addKey(e.zh, e.id)
    for (const p of e.zh.split(/\s*\/\s*/)) addKey(p, e.id)
    for (const a of e.aliases) addKey(a, e.id)
    for (const t of [...e.en, ...e.fr, ...e.de, ...e.other]) {
      addKey(t, e.id)
      // Also add singular/uppercase cross-ref forms
      if (t.endsWith('s') && t.length > 4) addKey(t.slice(0, -1), e.id)
    }
  }

  // Merge back-of-book index redirects into target entry aliases
  const entryById = new Map(entries.map((e) => [e.id, e]))
  let indexAliasCount = 0
  for (const r of redirects) {
    // Try to locate target entry from targetHint
    const hintParts = r.targetHint.split(/[；;]/).map((s) => s.trim())
    for (const part of hintParts) {
      const m = part.match(/^([\u4e00-\u9fff/、\s]+?)(?:\s+([A-Za-zÀ-ÿ].*))?$/)
      const zhTarget = m ? m[1].replace(/\s+/g, '') : ''
      const enTarget = m && m[2] ? m[2].trim() : ''
      const targetId =
        (zhTarget && termToId.get(zhTarget.toLowerCase())) ||
        (enTarget &&
          termToId.get(
            enTarget
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, ' ')
              .trim(),
          ))
      if (!targetId) continue
      const target = entryById.get(targetId)
      if (!target) continue
      if (
        r.aliasZh &&
        r.aliasZh.length >= 2 &&
        r.aliasZh !== target.zh &&
        !target.aliases.includes(r.aliasZh)
      ) {
        target.aliases.push(r.aliasZh)
        indexAliasCount++
      }
      if (
        r.aliasForeign &&
        r.aliasForeign.length >= 3 &&
        !target.aliases.includes(r.aliasForeign) &&
        ![...target.en, ...target.fr, ...target.de, ...target.other].some(
          (x) => x.toLowerCase() === r.aliasForeign.toLowerCase(),
        )
      ) {
        target.aliases.push(r.aliasForeign)
        indexAliasCount++
      }
    }
  }

  const ocrRefFixes = {
    algrebra: 'algebra',
    extlmacy: 'extimacy',
    signiher: 'signifier',
    signifler: 'signifier',
    objectpetita: 'objet petit a',
    'object petit a': 'objet petit a',
    'objet a': 'objet petit a',
  }

  // Extract cross-references from ALL-CAPS tokens in parentheses/brackets:
  // e.g. `(PHALLUS)`, `[LACK]`, `[SUBJECT SUPPOSED TO KNOW]`, `(OBJECT PETIT A)`
  for (const e of entries) {
    const refs = new Set()
    const capMatches = e.body.matchAll(
      /[（(\[［]\s*([A-Z][A-Z\s,'’-]{2,40})\s*[）)\]］]/g,
    )
    for (const m of capMatches) {
      const rawCandidate = m[1]
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
      const candidate = ocrRefFixes[rawCandidate] || rawCandidate
      const targetId = termToId.get(candidate)
      if (targetId && targetId !== e.id) {
        refs.add(targetId)
      }
    }
    e.seeAlso = [...refs]
  }

  return indexAliasCount
}

async function main() {
  const pdfPath = process.argv[2] || process.env.LACAN_DICT_PDF
  if (!pdfPath) {
    console.error(
      'Usage: node scripts/build-lacan-dict.mjs <path-to-lacan-dictionary.pdf>\n' +
        'Or set LACAN_DICT_PDF environment variable.',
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
  const pages = await extractPages(doc)
  const redirects = await parseBackIndexAliases(doc)
  await loadingTask.destroy()

  const entries = buildEntriesFromPages(pages)
  const indexAliasCount = attachCrossReferencesAndIndexAliases(
    entries,
    redirects,
  )

  const payload = {
    id: 'lacan-evans',
    title: '拉康精神分析介绍性辞典',
    subtitle: 'An Introductory Dictionary of Lacanian Psychoanalysis',
    author: '迪伦·埃文斯 (Dylan Evans) 著 · 李新雨 译',
    version: 1,
    entryCount: entries.length,
    entries,
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true })
  const json = JSON.stringify(payload)
  fs.writeFileSync(OUTPUT_PATH, json, 'utf8')

  const totalRefs = entries.reduce((sum, e) => sum + e.seeAlso.length, 0)
  const emptyBodies = entries.filter((e) => e.body.length < 40)
  console.log(
    `Built ${OUTPUT_PATH}: ${entries.length} entries, ${totalRefs} cross-refs, ${indexAliasCount} index aliases, ${(json.length / 1024).toFixed(1)} KB`,
  )
  if (emptyBodies.length) {
    console.warn(
      'Short/empty entries:',
      emptyBodies.map((e) => `${e.zh} (p.${e.page}, len=${e.body.length})`),
    )
  }

  // Spot-check key Lacanian entries
  const checks = [
    'objet-petit-a',
    'jouissance',
    'point-de-capiton',
    'real',
    'symbolic',
    'imaginary',
    'other',
    'foreclosure',
    'signifier',
    'sinthome',
    'thing',
    'letter',
    'need',
  ]
  for (const id of checks) {
    const e = entries.find((x) => x.id === id)
    if (!e) {
      console.warn('MISSING CHECK:', id)
    } else {
      console.log(
        `  [OK] ${e.id} | ${e.zh} | en=${e.en.join('/')} fr=${e.fr.join('/')} de=${e.de.join('/')} | refs=${e.seeAlso.length} | body=${e.body.length}c`,
      )
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
