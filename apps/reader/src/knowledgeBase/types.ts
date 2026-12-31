export type ChunkingMode =
  | 'dictionary_entry'
  | 'markdown_heading'
  | 'epub_chapter'
  | 'paragraph'
  | 'mechanical'

export type KBSourceFormat = 'pdf' | 'epub' | 'markdown' | 'txt' | 'note'

export type KBIndexMode = 'hybrid' | 'keyword'

export type EntryFallbackReason = 'too_few_entries' | 'not_sequential' | 'empty'

export interface KBMeta {
  embeddingModel: string
  dimension: number
  chunkingMode: ChunkingMode
  entryCount: number
  fallbackReason?: EntryFallbackReason
  failedChunks: number
  updatedAt: number
  indexMode?: KBIndexMode
  sourceFormat?: KBSourceFormat
  chunkSize?: number
  tags?: string[]
}

export interface KnowledgeBase {
  id: string
  name: string
  createdAt: number
  chunkCount: number
  enabled: boolean
  tags?: string[]
  meta?: KBMeta
}

export interface KBChunk {
  id: string
  kbId: string
  pageNumber: number
  text: string
  embedding: Float32Array
}

export type KBChunkData = Omit<KBChunk, 'id' | 'kbId' | 'embedding'>

export interface KBChunkPreview {
  id: string
  pageNumber: number
  text: string
}
