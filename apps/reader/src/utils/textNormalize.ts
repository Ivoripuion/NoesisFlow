const CJK = '\\u3400-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af'

// PDF text extraction often inserts a space between every CJK glyph. Remove
// those spaces without touching spaces between Latin words or line breaks.
const CJK_PAIR_SPACE = new RegExp(`([${CJK}])[ \\t]+(?=[${CJK}])`, 'g')
const CJK_BEFORE_PUNCT = /[ \t]+([，。、；：！？）」』】》])/g
const CJK_AFTER_OPEN = /([（「『【《])[ \t]+/g

export function normalizeCjkSpacing(text: string): string {
  return text
    .replace(CJK_PAIR_SPACE, '$1')
    .replace(CJK_BEFORE_PUNCT, '$1')
    .replace(CJK_AFTER_OPEN, '$1')
}

/**
 * Normalize a single-run text block (e.g. one PDF page) while preserving
 * meaningful word spacing.
 */
export function normalizeExtractedText(text: string): string {
  return normalizeCjkSpacing(
    text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' '),
  ).trim()
}
