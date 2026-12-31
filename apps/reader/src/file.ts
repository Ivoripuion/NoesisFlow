import { v4 as uuidv4 } from 'uuid'

import ePub, { Book } from '@flow/epubjs'

import { BookRecord, db } from './db'
import { mapExtToMimes } from './mime'
import { createPdfDocumentParams, loadPdfjs } from './utils/pdfjsConfig'

export async function fileToEpub(file: File) {
  const data = await file.arrayBuffer()
  return ePub(data)
}

export async function handleFiles(files: Iterable<File>) {
  const books = await db?.books.toArray()
  const newBooks = []

  for (const file of files) {
    if (mapExtToMimes['.zip'].includes(file.type)) {
      const { unpack } = await import('./sync')
      await unpack(file)
      continue
    }

    if (mapExtToMimes['.pdf']?.includes(file.type)) {
      let book = books?.find((b) => b.name === file.name)
      if (!book) {
        book = await addPdf(file)
      }
      newBooks.push(book)
      continue
    }

    if (!mapExtToMimes['.epub'].includes(file.type)) {
      console.error(`Unsupported file type: ${file.type}`)
      continue
    }

    let book = books?.find((b) => b.name === file.name)

    if (!book) {
      book = await addBook(file)
    }

    newBooks.push(book)
  }

  return newBooks
}

export async function addBook(file: File) {
  const epub = await fileToEpub(file)
  const metadata = await epub.loaded.metadata

  const book: BookRecord = {
    id: uuidv4(),
    name: file.name || `${metadata.title}.epub`,
    size: file.size,
    metadata,
    createdAt: Date.now(),
    definitions: [],
    annotations: [],
  }
  db?.books.add(book)
  addFile(book.id, file, epub)
  return book
}

export async function addPdf(file: File) {
  const pdfjsLib = await loadPdfjs()

  const arrayBuffer = await file.arrayBuffer()
  const loadingTask = pdfjsLib.getDocument(createPdfDocumentParams(arrayBuffer))
  const pdf = await loadingTask.promise

  try {
    // Check for selectable text on first page
    const firstPage = await pdf.getPage(1)
    const textContent = await firstPage.getTextContent()
    const totalText = textContent.items
      .filter((item: any) => 'str' in item)
      .map((item: any) => item.str)
      .join('')

    const hasText = totalText.trim().length > 10
    if (!hasText) {
      console.warn(
        `PDF "${file.name}" appears to have no selectable text (scanned PDF)`,
      )
    }

    // Generate cover from first page
    let cover: string | null = null
    try {
      const viewport = firstPage.getViewport({ scale: 0.5 })
      const canvas = document.createElement('canvas')
      canvas.width = viewport.width
      canvas.height = viewport.height
      const ctx = canvas.getContext('2d')!
      await firstPage.render({ canvas, context: ctx, viewport } as any).promise
      cover = canvas.toDataURL('image/jpeg', 0.8)
      canvas.remove()
    } catch (e) {
      console.warn('Failed to generate PDF cover:', e)
    }

    const info = await pdf
      .getMetadata()
      .then((m: any) => m?.info || {})
      .catch(() => ({}))

    const book: BookRecord = {
      id: uuidv4(),
      name: file.name || `${info.Title || 'Untitled'}.pdf`,
      size: file.size,
      metadata: {} as any,
      type: 'pdf',
      pdfMetadata: {
        title: info.Title || file.name,
        numPages: pdf.numPages,
      },
      createdAt: Date.now(),
      definitions: [],
      annotations: [],
      percentage: 0,
    }

    db?.books.add(book)
    db?.files.add({ id: book.id, file })
    db?.covers.add({ id: book.id, cover })

    return book
  } finally {
    void loadingTask.destroy().catch(() => undefined)
  }
}

export async function addFile(id: string, file: File, epub?: Book) {
  db?.files.add({ id, file })

  if (!epub) {
    epub = await fileToEpub(file)
  }

  const url = await epub.coverUrl()
  const cover = url && (await toDataUrl(url))
  db?.covers.add({ id, cover })
}

export function readBlob(fn: (reader: FileReader) => void) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      resolve(reader.result as string)
    })
    fn(reader)
  })
}

async function toDataUrl(url: string) {
  const res = await fetch(url)
  const buffer = await res.blob()
  return readBlob((r) => r.readAsDataURL(buffer))
}

export async function fetchBook(url: string) {
  const filename = decodeURIComponent(/\/([^/]*\.epub)$/i.exec(url)?.[1] ?? '')
  const books = await db?.books.toArray()
  const book = books?.find((b) => b.name === filename)

  return (
    book ??
    fetch(url)
      .then((res) => res.blob())
      .then((blob) => addBook(new File([blob], filename)))
  )
}
