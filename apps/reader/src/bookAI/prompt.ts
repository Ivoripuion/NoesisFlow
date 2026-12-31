export const BOOK_CHAT_TEMPERATURE = 0.3
export const MAX_INPUT_CHARS = 4000

export const CONTEXT_BUDGET = {
  total: 24000,
  currentChapter: 12000,
  bookHits: 4000,
  kb: 3000,
  digest: 2500,
  history: 3000,
  historyMessages: 6,
  bookHitSections: 3,
  snippetsPerSection: 2,
  snippetBefore: 250,
  snippetAfter: 450,
  maxKBResults: 3,
} as const

export function buildSystemPrompt(
  bookTitle: string,
  toc?: string,
  personaPrompt?: string,
): string {
  const lines = [
    `You are a reading assistant helping the user understand the book "${bookTitle}".`,
  ]

  const trimmedPersona = personaPrompt?.trim()
  if (trimmedPersona) {
    lines.push('', 'Domain & Reading Methodology:', trimmedPersona)
  }

  lines.push(
    '',
    'Grounding & Citation Rules:',
    '- Base your answer on the numbered excerpts in the user message. Cite factual claims with [n].',
    '- If the excerpts do not contain the answer, say so explicitly instead of guessing.',
    '- If the exact term the user asks about does not appear, consider related word forms and near synonyms in the excerpts, and say which term the book actually uses.',
    '- You may add general knowledge only when you clearly label it as not coming from the book.',
    '- Never invent quotations, chapter names, or page numbers.',
    '- Answer in the same language as the question, even when the excerpts use another language.',
    '- Give a complete, substantive answer. Do not pad, but do not omit relevant details.',
    '- For yes/no questions, answer directly first, then explain the evidence briefly.',
    '- If the user explicitly asks for a short answer, be brief.',
  )

  if (toc) {
    lines.push(
      '',
      'Book structure (section titles):',
      toc,
      '- Use this section list to answer questions about where a topic is covered, and say explicitly when no dedicated section exists.',
    )
  }

  return lines.join('\n')
}

export function buildUserPrompt(
  question: string,
  contextBlock: string,
): string {
  const sources = contextBlock.trim()
    ? contextBlock.trim()
    : '(No relevant excerpts were found in this book.)'
  return `[Sources]\n${sources}\n\nQuestion: ${question}`
}

export const DIGEST_MAP_PROMPT = [
  'Summarize this part of a book for a whole-book digest.',
  'Keep the original language, character names, technical terms, and key facts.',
  'Write 150-250 words of plain prose.',
  'Do not add headings, preamble, or commentary.',
].join(' ')

export const DIGEST_REDUCE_PROMPT = [
  'Merge these partial summaries of a book into one summary.',
  'Remove repetition, preserve character names, terms, and important events.',
  'Keep the original language. Write at most 400 words of plain prose.',
  'Do not add headings or commentary.',
].join(' ')

export const DIGEST_FINAL_PROMPT = [
  'Create a compact digest of the whole book from these partial summaries.',
  'Preserve the original language, main characters, core concepts, and the overall structure.',
  'Write 400-600 words of plain prose.',
  'Do not add headings or commentary.',
].join(' ')
