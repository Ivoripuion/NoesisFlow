export type BookChatRole = 'user' | 'assistant'

export type BookChatSourceKind =
  | 'chapter'
  | 'book'
  | 'knowledge_base'
  | 'digest'

export interface BookChatSource {
  kind: BookChatSourceKind
  label: string
  sectionIndex?: number
  href?: string
  kbId?: string
  kbName?: string
  pageNumber?: number
  /** Hybrid / keyword score for knowledge-base sources. */
  similarity?: number
  vectorSimilarity?: number
  keywordScore?: number
}

export type BookChatMessageStatus = 'complete' | 'aborted' | 'error'

export interface BookConversation {
  id: string
  bookId: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface BookChatMessage {
  id: string
  conversationId: string
  bookId: string
  role: BookChatRole
  content: string
  sources?: BookChatSource[]
  status: BookChatMessageStatus
  error?: string
  createdAt: number
}

export interface BookDigest {
  bookId: string
  text: string
  fingerprint: string
  sectionCount: number
  totalChars: number
  modelName?: string
  createdAt: number
  updatedAt: number
}

export type DigestPhase = 'map' | 'reduce' | 'done'

export interface DigestProgress {
  phase: DigestPhase
  current: number
  total: number
  failed?: number
}

export interface BookSectionText {
  index: number
  href: string
  label: string
  text: string
  /** Cached lowercase copy for retrieval scoring. */
  lower?: string
}
