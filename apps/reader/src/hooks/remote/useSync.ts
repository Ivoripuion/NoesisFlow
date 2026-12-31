import { useCallback, useEffect, useRef } from 'react'
import { useSnapshot } from 'valtio'

import { Annotation } from '@flow/reader/annotation'
import { BookRecord } from '@flow/reader/db'
import type { DocumentTab } from '@flow/reader/models'

import { useRemoteBooks } from './useRemote'

export function useSync(tab: DocumentTab) {
  const { mutate } = useRemoteBooks()
  const { location, book } = useSnapshot(tab)

  const id = tab.book.id

  const uploadTimer = useRef<number | null>(null)
  const pendingUpload = useRef<BookRecord[] | null>(null)

  const flushUpload = useCallback(() => {
    if (uploadTimer.current !== null) {
      window.clearTimeout(uploadTimer.current)
      uploadTimer.current = null
    }
    const data = pendingUpload.current
    pendingUpload.current = null
    if (!data) return
    void import('@flow/reader/sync').then(({ uploadData }) => {
      uploadData(data)
    })
  }, [])

  const scheduleUpload = useCallback(
    (books: BookRecord[]) => {
      pendingUpload.current = books
      if (uploadTimer.current !== null) return

      uploadTimer.current = window.setTimeout(flushUpload, 2000)
    },
    [flushUpload],
  )

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushUpload()
    }
    // `pagehide`/`visibilitychange` fire on browser close, where component
    // cleanup does not run; flush pending progress before the page goes away.
    window.addEventListener('pagehide', flushUpload)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('pagehide', flushUpload)
      document.removeEventListener('visibilitychange', handleVisibility)
      flushUpload()
    }
  }, [flushUpload])

  const sync = useCallback(
    (changes: Partial<BookRecord>) => {
      const result: { books: BookRecord[] | null } = { books: null }

      // to remove effect dependency `remoteBooks`
      mutate(
        (remoteBooks) => {
          if (!remoteBooks) return
          const i = remoteBooks.findIndex((b) => b.id === id)
          if (i < 0) return remoteBooks

          const next = [...remoteBooks]
          next[i] = {
            ...next[i]!,
            ...changes,
          }
          result.books = next
          return next
        },
        { revalidate: false },
      )

      if (result.books) scheduleUpload(result.books)
    },
    [id, mutate, scheduleUpload],
  )

  useEffect(() => {
    const changes: Partial<BookRecord> = { percentage: book.percentage }
    // PDFs use `page:N` locators which must not pollute EPUB's `cfi`.
    if (tab.isBook) changes.cfi = location?.start.cfi
    sync(changes)
  }, [sync, tab, book.percentage, location?.start.cfi])

  useEffect(() => {
    sync({
      definitions: book.definitions as string[],
    })
  }, [book.definitions, sync])

  useEffect(() => {
    sync({
      annotations: book.annotations as Annotation[],
    })
  }, [book.annotations, sync])

  useEffect(() => {
    sync({
      configuration: book.configuration,
    })
  }, [book.configuration, sync])
}
