import {
  chunkPDFPages,
  parsePDFDocument,
  type ChunkTextResult,
  type DocumentPage,
} from './docParser'

export type PDFPage = DocumentPage
export type { ChunkTextResult }

export async function parsePDF(file: File): Promise<PDFPage[]> {
  return parsePDFDocument(file)
}

export function chunkText(
  pages: PDFPage[],
  chunkSize = 800,
  overlap = 120,
): ChunkTextResult {
  return chunkPDFPages(pages, chunkSize, overlap)
}
