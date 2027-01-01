import { useBoolean } from '@literal-ui/hooks'
import clsx from 'clsx'
import { useLiveQuery } from 'dexie-react-hooks'
import Head from 'next/head'
import { useRouter } from 'next/router'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  MdArrowForward,
  MdAutoStories,
  MdBookmarkBorder,
  MdCheckBox,
  MdCheckBoxOutlineBlank,
  MdCheckCircle,
  MdClose,
  MdCloudUpload,
  MdDeleteOutline,
  MdFileUpload,
  MdGridView,
  MdLibraryBooks,
  MdLink,
  MdMenuBook,
  MdOutlineFileDownload,
  MdOutlineShare,
  MdPalette,
  MdPictureAsPdf,
  MdPlayArrow,
  MdSearch,
  MdSmartToy,
  MdSort,
  MdViewList,
} from 'react-icons/md'
import { RiBook2Line } from 'react-icons/ri'
import { usePrevious, useSet } from 'react-use'

import { Button, DropZone, ReaderGridView, TextField } from '../components'
import { Settings } from '../components/pages'
import { BookRecord, CoverRecord, db } from '../db'
import { addFile, fetchBook, handleFiles } from '../file'
import {
  useDictionaryJump,
  useDisablePinchZooming,
  useLibrary,
  useRemoteBooks,
  useRemoteFiles,
  useSetAction,
  useTranslation,
} from '../hooks'
import { PdfTab, reader, useReaderSnapshot } from '../models'
import { copy } from '../utils'

const SOURCE = 'src'

type ShelfSection = 'all' | 'reading' | 'epub' | 'pdf'
type SortBy = 'recent' | 'newest' | 'title'
type ViewLayout = 'grid' | 'list'

function formatRelativeTime(ts?: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const mins = Math.floor(diff / 60000)
  if (mins < 2) return '<1m'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  return new Date(ts).toLocaleDateString()
}

type ParsedReaderRoute =
  | { kind: 'home' }
  | { kind: 'read'; bookId: string; page?: number }
  | { kind: 'settings' }

const LOCALE_PREFIX_RE = /^\/(en-US|zh-CN|ja-JP)(?=\/|$)/

function parseReaderRoute(asPath: string): ParsedReaderRoute {
  const clean = asPath.replace(LOCALE_PREFIX_RE, '') || '/'
  const [rawPath = '/', rawQuery = ''] = clean.split('?')
  const trimmedPath = rawPath.replace(/\/+$/, '') || '/'

  if (trimmedPath === '/settings') {
    return { kind: 'settings' }
  }

  const readMatch = trimmedPath.match(/^\/read\/(.+)$/)
  if (readMatch && readMatch[1]) {
    let bookId = readMatch[1]
    try {
      bookId = decodeURIComponent(bookId)
    } catch {
      // Keep raw segment if malformed percent-encoding
    }
    const params = new URLSearchParams(rawQuery)
    const rawPage = params.get('page')
    const parsedPage = rawPage ? parseInt(rawPage, 10) : NaN
    return {
      kind: 'read',
      bookId,
      page:
        Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : undefined,
    }
  }

  return { kind: 'home' }
}

function normalizeRoutePath(route: ParsedReaderRoute): string {
  if (route.kind === 'settings') return '/settings'
  if (route.kind === 'read') {
    const base = `/read/${encodeURIComponent(route.bookId)}`
    return route.page && route.page >= 1 ? `${base}?page=${route.page}` : base
  }
  return '/'
}

function routeBaseKey(pathWithQuery: string): string {
  return pathWithQuery.split('?')[0] || '/'
}

export default function Index() {
  const { focusedTab, showingHome } = useReaderSnapshot()
  const router = useRouter()

  const initialWindowPath =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : router.asPath
  const initialSrc =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get(SOURCE)
      : null
  const initialRoute = parseReaderRoute(initialWindowPath)

  const [loading, setLoading] = useState(Boolean(initialSrc))
  const [restoringRoute, setRestoringRoute] = useState(
    !initialSrc && initialRoute.kind !== 'home',
  )

  const hydratedRef = useRef(false)
  const applyingFromUrlRef = useRef(false)
  const lastSyncedUrlRef = useRef<string | null>(null)
  const hadSrcQueryRef = useRef(Boolean(initialSrc))
  const pageSyncTimerRef = useRef<number | null>(null)

  useDisablePinchZooming()

  // Extract reactive primitives from focusedTab for clean URL synchronization
  const focusedTabId = focusedTab?.id
  const focusedIsBook = Boolean(focusedTab?.isBook)
  const focusedIsPdf = Boolean(focusedTab?.isPdf)
  const focusedIsPage = Boolean(focusedTab?.isPage)
  const focusedPdfPage = focusedIsPdf
    ? (focusedTab as unknown as PdfTab).rendered
      ? (focusedTab as unknown as PdfTab).currentPage
      : (focusedTab as unknown as PdfTab).pendingInitialPage ?? 0
    : 0

  const applyRouteToReader = useCallback(
    async (route: ParsedReaderRoute): Promise<string> => {
      if (route.kind === 'home') {
        reader.showHome()
        return '/'
      }

      if (route.kind === 'settings') {
        reader.addTab(Settings)
        return '/settings'
      }

      // First check if this book is already mounted in an open tab (0ms switch)
      for (let g = 0; g < reader.groups.length; g++) {
        const grp = reader.groups[g]!
        const tIdx = grp.tabs.findIndex((t) => t.id === route.bookId)
        if (tIdx !== -1) {
          reader.selectTab(g, tIdx)
          const existingTab = grp.tabs[tIdx]
          if (existingTab instanceof PdfTab && route.page) {
            if (existingTab.rendered) existingTab.goToPage(route.page)
            else existingTab.pendingInitialPage = route.page
          }
          return normalizeRoutePath(route)
        }
      }

      // Otherwise load BookRecord directly from local IndexedDB
      const book = await db?.books.get(route.bookId)
      if (!book) {
        reader.showHome()
        return '/'
      }

      const tab = reader.addTab(book)
      if (tab instanceof PdfTab && route.page) {
        if (tab.rendered) tab.goToPage(route.page)
        else tab.pendingInitialPage = route.page
      }
      return normalizeRoutePath(route)
    },
    [],
  )

  // External `?src=<book-url>` import support
  useEffect(() => {
    let src = router.query[SOURCE]
    if (!src) return
    if (!Array.isArray(src)) src = [src]
    hadSrcQueryRef.current = true

    Promise.all(
      src.map((s) =>
        fetchBook(s).then((b) => {
          reader.addTab(b)
        }),
      ),
    ).finally(() => {
      hydratedRef.current = true
      setRestoringRoute(false)
      setLoading(false)
    })
  }, [router.query])

  // Direction A: URL -> Reader (initial F5 refresh restore + browser Back/Forward)
  useEffect(() => {
    if (!router.isReady) return
    if (router.query[SOURCE]) return

    const route = parseReaderRoute(router.asPath)
    const canonical = normalizeRoutePath(route)

    // Ignore URL updates that we ourselves just pushed/replaced
    if (hydratedRef.current && canonical === lastSyncedUrlRef.current) {
      return
    }

    let cancelled = false
    applyingFromUrlRef.current = true

    void (async () => {
      try {
        const resolved = await applyRouteToReader(route)
        if (cancelled) return
        lastSyncedUrlRef.current = resolved
        if (resolved !== canonical) {
          await router.replace(resolved, undefined, { shallow: true })
        }
      } finally {
        if (!cancelled) {
          hydratedRef.current = true
          applyingFromUrlRef.current = false
          setRestoringRoute(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [router.isReady, router.asPath, router.query, router, applyRouteToReader])

  // Direction B: Reader -> URL (reflect active book, PDF page, Settings, or Home in URL)
  useEffect(() => {
    if (
      !router.isReady ||
      !hydratedRef.current ||
      applyingFromUrlRef.current ||
      loading ||
      restoringRoute
    ) {
      return
    }

    let target = '/'
    if (!showingHome && focusedTabId) {
      if (focusedIsPdf) {
        const base = `/read/${encodeURIComponent(focusedTabId)}`
        target = focusedPdfPage > 0 ? `${base}?page=${focusedPdfPage}` : base
      } else if (focusedIsBook) {
        target = `/read/${encodeURIComponent(focusedTabId)}`
      } else if (focusedIsPage) {
        target = '/settings'
      }
    }

    if (target === lastSyncedUrlRef.current) return

    const prevPath = lastSyncedUrlRef.current ?? '/'
    const isSameBase = routeBaseKey(target) === routeBaseKey(prevPath)

    if (pageSyncTimerRef.current !== null) {
      window.clearTimeout(pageSyncTimerRef.current)
      pageSyncTimerRef.current = null
    }

    const commit = (replaceOnly: boolean) => {
      lastSyncedUrlRef.current = target
      if (replaceOnly || hadSrcQueryRef.current) {
        hadSrcQueryRef.current = false
        void router.replace(target, undefined, { shallow: true })
      } else {
        void router.push(target, undefined, { shallow: true })
      }
    }

    if (isSameBase) {
      // Same book page turn: debounce replaceState so rapid PDF scrolling never hits browser throttle
      pageSyncTimerRef.current = window.setTimeout(() => {
        pageSyncTimerRef.current = null
        commit(true)
      }, 160)
    } else {
      // Book / Library / Settings navigation: push clean history entry immediately
      commit(false)
    }

    return () => {
      if (pageSyncTimerRef.current !== null) {
        window.clearTimeout(pageSyncTimerRef.current)
        pageSyncTimerRef.current = null
      }
    }
  }, [
    router,
    router.isReady,
    showingHome,
    focusedTabId,
    focusedIsBook,
    focusedIsPdf,
    focusedIsPage,
    focusedPdfPage,
    loading,
    restoringRoute,
  ])

  useEffect(() => {
    if ('launchQueue' in window && 'LaunchParams' in window) {
      window.launchQueue.setConsumer((params) => {
        console.log('launchQueue', params)
        if (params.files.length) {
          Promise.all(params.files.map((f) => f.getFile()))
            .then((files) => handleFiles(files))
            .then((books) => books.forEach((b) => reader.addTab(b)))
        }
      })
    }
  }, [])

  return (
    <>
      <Head>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no"
        />
        <title>
          {showingHome
            ? 'NoesisFlow — Library'
            : focusedTab?.title
            ? `${focusedTab.title} · NoesisFlow`
            : 'NoesisFlow'}
        </title>
      </Head>
      <ReaderGridView />
      {loading || restoringRoute || <Library />}
    </>
  )
}

const Library: React.FC = () => {
  const books = useLibrary()
  const covers = useLiveQuery(() => db?.covers.toArray() ?? [])
  const t = useTranslation('home')
  const tAll = useTranslation()
  const setAction = useSetAction()
  const [, setDictionaryJump] = useDictionaryJump()

  const { data: remoteBooks, mutate: mutateRemoteBooks } = useRemoteBooks()
  const { data: remoteFiles, mutate: mutateRemoteFiles } = useRemoteFiles()
  const previousRemoteBooks = usePrevious(remoteBooks)
  const previousRemoteFiles = usePrevious(remoteFiles)

  const [select, toggleSelect] = useBoolean(false)
  const [showRemoteUrl, toggleRemoteUrl] = useBoolean(false)
  const [selectedBookIds, { add, has, toggle, reset }] = useSet<string>()
  const [searchQuery, setSearchQuery] = useState('')
  const [shelf, setShelf] = useState<ShelfSection>('all')
  const [sortBy, setSortBy] = useState<SortBy>('recent')
  const [viewLayout, setViewLayout] = useState<ViewLayout>(() => {
    if (typeof window === 'undefined') return 'grid'
    return (localStorage.getItem('flow.libraryLayout') as ViewLayout) || 'grid'
  })

  const [loading, setLoading] = useState<string | undefined>()
  const [readyToSync, setReadyToSync] = useState(false)

  const { showingHome, groups } = useReaderSnapshot()

  useEffect(() => {
    try {
      localStorage.setItem('flow.libraryLayout', viewLayout)
    } catch {
      // ignore storage quota errors
    }
  }, [viewLayout])

  useEffect(() => {
    if (previousRemoteFiles && remoteFiles) {
      db?.books.toArray().then(async (books) => {
        if (books.length === 0) return

        const newRemoteBooks = remoteFiles.map((f) =>
          books.find((b) => b.name === f.name),
        ) as BookRecord[]

        const { uploadData } = await import('../sync')
        uploadData(newRemoteBooks)
        mutateRemoteBooks(newRemoteBooks, { revalidate: false })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mutateRemoteBooks, remoteFiles])

  useEffect(() => {
    if (!previousRemoteBooks && remoteBooks) {
      db?.books.toArray().then((localBooks) => {
        const localById = new Map(localBooks.map((b) => [b.id, b]))
        const merged = remoteBooks.map((remote) => {
          const local = localById.get(remote.id)
          if (!local) return remote
          return (local.updatedAt ?? 0) >= (remote.updatedAt ?? 0)
            ? local
            : remote
        })
        db?.books.bulkPut(merged).then(() => setReadyToSync(true))
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteBooks])

  useEffect(() => {
    if (!remoteFiles || !readyToSync) return

    db?.books.toArray().then(async (books) => {
      const { dbx } = await import('../sync')

      for (const remoteFile of remoteFiles) {
        const book = books.find((b) => b.name === remoteFile.name)
        if (!book) continue

        const file = await db?.files.get(book.id)
        if (file) continue

        setLoading(book.id)
        await dbx
          .filesDownload({ path: `/files/${remoteFile.name}` })
          .then((d) => {
            const blob: Blob = (d.result as any).fileBlob
            return addFile(book.id, new File([blob], book.name))
          })
        setLoading(undefined)
      }
    })
  }, [readyToSync, remoteFiles])

  useEffect(() => {
    if (!select) reset()
  }, [reset, select])

  const coverMap = useMemo(
    () => new Map(covers?.map((c) => [c.id, c.cover]) ?? []),
    [covers],
  )

  const remoteFileNameSet = useMemo(
    () => new Set(remoteFiles?.map((f) => f.name) ?? []),
    [remoteFiles],
  )

  const stats = useMemo(() => {
    const all = books ?? []
    let epubCount = 0
    let pdfCount = 0
    let readingCount = 0
    for (const b of all) {
      const isPdf = b.type === 'pdf' || b.name.toLowerCase().endsWith('.pdf')
      if (isPdf) pdfCount++
      else epubCount++
      const pct = b.percentage ?? 0
      if (pct > 0 && pct < 0.99) readingCount++
    }
    return { total: all.length, epubCount, pdfCount, readingCount }
  }, [books])

  const heroBook = useMemo(() => {
    if (!books || books.length === 0) return null
    return [...books].sort(
      (a, b) =>
        (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0),
    )[0]
  }, [books])

  const filteredBooks = useMemo(() => {
    if (!books) return []
    const q = searchQuery.trim().toLowerCase()
    const list = books.filter((book) => {
      const isPdf =
        book.type === 'pdf' || book.name.toLowerCase().endsWith('.pdf')
      if (shelf === 'pdf' && !isPdf) return false
      if (shelf === 'epub' && isPdf) return false
      if (shelf === 'reading') {
        const pct = book.percentage ?? 0
        if (!(pct > 0 && pct < 0.99)) return false
      }
      if (q) {
        const creator = book.metadata?.creator ?? ''
        return (
          book.name.toLowerCase().includes(q) ||
          creator.toLowerCase().includes(q)
        )
      }
      return true
    })

    return [...list].sort((a, b) => {
      if (sortBy === 'title') {
        return a.name.localeCompare(b.name)
      }
      if (sortBy === 'newest') {
        return (b.createdAt ?? 0) - (a.createdAt ?? 0)
      }
      return (
        (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
      )
    })
  }, [books, shelf, searchQuery, sortBy])

  const openBook = (book: BookRecord) => {
    reader.addTab(book)
  }

  if (!showingHome) return null
  if (!books) return null

  const selectedBooks = [...selectedBookIds]
    .map((id) => books.find((b) => b.id === id))
    .filter((b): b is BookRecord => Boolean(b))
  const allSelected =
    filteredBooks.length > 0 &&
    filteredBooks.every((b) => selectedBookIds.has(b.id))

  const shelfTitleMap: Record<ShelfSection, string> = {
    all: t('shelf.all'),
    reading: t('shelf.reading'),
    epub: t('shelf.epub'),
    pdf: t('shelf.pdf'),
  }

  const showHero =
    heroBook &&
    !searchQuery.trim() &&
    !select &&
    (shelf === 'all' || shelf === 'reading')

  return (
    <DropZone
      className="flex h-full w-full overflow-hidden"
      onDrop={(e) => {
        const bookId = e.dataTransfer.getData('text/plain')
        const book = books.find((b) => b.id === bookId)
        if (book) reader.addTab(book)

        handleFiles(e.dataTransfer.files)
      }}
    >
      {/* Elegant Left Library Navigation (Apple Books / Readwise Reader style) */}
      <aside className="bg-surface1 border-outline-variant/40 hidden w-56 shrink-0 flex-col justify-between border-r px-3 py-5 md:flex">
        <div className="space-y-6">
          {/* Library Collections */}
          <div className="space-y-1">
            <div className="text-outline px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider">
              {t('nav.library')}
            </div>
            {(
              [
                ['all', t('shelf.all'), MdAutoStories, stats.total],
                [
                  'reading',
                  t('shelf.reading'),
                  MdPlayArrow,
                  stats.readingCount,
                ],
                ['epub', t('shelf.epub'), RiBook2Line, stats.epubCount],
                ['pdf', t('shelf.pdf'), MdPictureAsPdf, stats.pdfCount],
              ] as const
            ).map(([key, label, Icon, count]) => {
              const active = shelf === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setShelf(key)}
                  className={clsx(
                    'flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-[13px] transition-colors',
                    active
                      ? 'bg-primary-container text-on-primary-container font-medium'
                      : 'text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface',
                  )}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon
                      size={17}
                      className={active ? 'text-primary' : 'text-outline'}
                    />
                    <span className="truncate">{label}</span>
                  </span>
                  <span
                    className={clsx(
                      'font-mono text-[11px]',
                      active ? 'opacity-80' : 'text-outline',
                    )}
                  >
                    {count}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Scholarly Research Tools */}
          <div className="space-y-1">
            <div className="text-outline px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider">
              {t('nav.research')}
            </div>
            <button
              type="button"
              onClick={() => {
                setDictionaryJump({ dictId: 'all' })
                setAction('dictionary')
              }}
              className="text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-[13px] transition-colors"
            >
              <span className="flex items-center gap-2.5 truncate">
                <MdMenuBook size={17} className="text-primary" />
                <span className="truncate">{tAll('dictionary.title')}</span>
              </span>
              <span className="bg-primary-container/70 text-on-primary-container rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium">
                2,972
              </span>
            </button>
            <button
              type="button"
              onClick={() => setAction('kb')}
              className="text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] transition-colors"
            >
              <MdLibraryBooks size={17} className="text-outline" />
              <span className="truncate">{tAll('kb.title')}</span>
            </button>
            <button
              type="button"
              onClick={() => setAction('ai')}
              className="text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] transition-colors"
            >
              <MdSmartToy size={17} className="text-outline" />
              <span className="truncate">{tAll('ai.title')}</span>
            </button>
            <button
              type="button"
              onClick={() => setAction('theme')}
              className="text-on-surface-variant hover:bg-on-surface/5 hover:text-on-surface flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] transition-colors"
            >
              <MdPalette size={17} className="text-outline" />
              <span className="truncate">{tAll('theme.title')}</span>
            </button>
          </div>
        </div>

        {/* Bottom Primary Import Actions */}
        <div className="border-outline-variant/40 space-y-2 border-t pt-4">
          <Button className="relative w-full overflow-hidden">
            <input
              type="file"
              accept="application/epub+zip,application/epub,application/zip,application/pdf"
              className="absolute inset-0 cursor-pointer opacity-0"
              onChange={(e) => {
                const files = e.target.files
                if (files) handleFiles(files)
                e.target.value = ''
              }}
              multiple
            />
            <MdFileUpload size={17} />
            {t('import')}
          </Button>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={toggleRemoteUrl}
              className={clsx(
                'border-outline-variant/60 flex items-center justify-center gap-1 rounded-xl border py-1.5 text-xs transition-colors',
                showRemoteUrl
                  ? 'bg-primary-container text-on-primary-container border-primary/40 font-medium'
                  : 'bg-surface text-on-surface-variant hover:text-on-surface',
              )}
            >
              <MdLink size={14} />
              <span className="truncate">{t('remote_url')}</span>
            </button>
            <button
              type="button"
              disabled={books.length === 0}
              onClick={async () => {
                const { pack } = await import('../sync')
                await pack()
              }}
              className="bg-surface border-outline-variant/60 text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1 rounded-xl border py-1.5 text-xs transition-colors disabled:opacity-40"
            >
              <MdOutlineFileDownload size={14} />
              <span className="truncate">{t('export')}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Editorial Bookshelf Canvas */}
      <main className="scroll min-w-0 flex-1 overflow-y-auto px-5 py-6 sm:px-9 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-7">
          {/* Active Open Session Quick Return Banner */}
          {groups.length > 0 && reader.focusedTab && (
            <div className="bg-primary-container/50 border-primary/30 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="bg-primary h-2 w-2 shrink-0 rounded-full" />
                <span className="text-on-surface-variant text-xs">
                  {tAll('shell.active_reading')}:
                </span>
                <span className="text-on-surface truncate text-xs font-semibold">
                  {reader.focusedTab.title.replace(/\.(epub|pdf)$/i, '')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => reader.resumeReading()}
                className="bg-primary text-on-primary inline-flex shrink-0 items-center gap-1 rounded-xl px-3 py-1 text-xs font-medium transition-opacity hover:opacity-90"
              >
                <span>{tAll('shell.resume_reading')}</span>
                <MdArrowForward size={14} />
              </button>
            </div>
          )}

          {/* Mobile Quick Actions & Shelf Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 md:hidden">
            <div>
              <h1 className="typescale-title-large text-on-surface font-semibold">
                NoesisFlow
              </h1>
              <div className="typescale-body-small text-outline">
                {t('book_count').replace('{n}', String(books.length))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" compact onClick={toggleRemoteUrl}>
                <MdLink size={15} />
              </Button>
              <Button compact className="relative overflow-hidden">
                <input
                  type="file"
                  accept="application/epub+zip,application/epub,application/zip,application/pdf"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  onChange={(e) => {
                    const files = e.target.files
                    if (files) handleFiles(files)
                    e.target.value = ''
                  }}
                  multiple
                />
                <MdFileUpload size={15} />
                {t('import')}
              </Button>
            </div>
          </div>

          {/* Expandable Remote URL Bar */}
          {showRemoteUrl && (
            <div className="bg-surface1 border-outline-variant/50 rounded-2xl border p-3.5">
              <TextField
                name={SOURCE}
                placeholder="https://link.to/remote.epub"
                type="url"
                hideLabel
                autoFocus
                actions={[
                  {
                    title: t('share'),
                    Icon: MdOutlineShare,
                    onClick(el) {
                      if (el?.reportValidity()) {
                        copy(`${window.location.origin}/?${SOURCE}=${el.value}`)
                      }
                    },
                  },
                  {
                    title: t('download'),
                    Icon: MdOutlineFileDownload,
                    onClick(el) {
                      if (el?.reportValidity()) fetchBook(el.value)
                    },
                  },
                ]}
              />
            </div>
          )}

          {/* Continue Reading Spotlight Hero Card */}
          {showHero && heroBook && (
            <HeroSpotlight
              book={heroBook}
              cover={coverMap.get(heroBook.id)}
              onResume={() => openBook(heroBook)}
              onOpenDict={() => {
                setDictionaryJump({ dictId: 'all' })
                setAction('dictionary')
              }}
            />
          )}

          {/* Shelf Header, Search, View Switcher & Batch Controls */}
          {books.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-on-surface text-lg font-semibold tracking-tight">
                    {shelfTitleMap[shelf]}
                  </h2>
                  <span className="text-outline font-mono text-xs">
                    {filteredBooks.length}
                  </span>
                </div>

                {/* Mobile shelf filter pills */}
                <div className="bg-surface-variant/70 flex items-center rounded-lg p-0.5 md:hidden">
                  {(['all', 'epub', 'pdf'] as ShelfSection[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setShelf(s)}
                      className={clsx(
                        'rounded-md px-2 py-0.5 text-xs transition-all',
                        shelf === s
                          ? 'bg-surface text-on-surface font-medium shadow-sm'
                          : 'text-outline',
                      )}
                    >
                      {s === 'all' ? t('filter.all') : s.toUpperCase()}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {select ? (
                    <>
                      <Button
                        compact
                        variant="secondary"
                        onClick={toggleSelect}
                      >
                        {t('cancel')}
                      </Button>
                      {allSelected ? (
                        <Button compact variant="secondary" onClick={reset}>
                          {t('deselect_all')}
                        </Button>
                      ) : (
                        <Button
                          compact
                          variant="secondary"
                          onClick={() =>
                            filteredBooks.forEach((b) => add(b.id))
                          }
                        >
                          {t('select_all')}
                        </Button>
                      )}
                      <Button
                        compact
                        variant="secondary"
                        disabled={selectedBooks.length === 0}
                        onClick={async () => {
                          toggleSelect()
                          const { dbx } = await import('../sync')

                          for (const book of selectedBooks) {
                            const remoteFile = remoteFiles?.find(
                              (f) => f.name === book.name,
                            )
                            if (remoteFile) continue

                            const file = await db?.files.get(book.id)
                            if (!file) continue

                            setLoading(book.id)
                            await dbx.filesUpload({
                              path: `/files/${book.name}`,
                              contents: file.file,
                            })
                            setLoading(undefined)

                            mutateRemoteFiles()
                          }
                        }}
                      >
                        <MdCloudUpload size={15} />
                        {t('upload')}
                      </Button>
                      <Button
                        compact
                        disabled={selectedBooks.length === 0}
                        className="!bg-error !text-on-error"
                        onClick={async () => {
                          toggleSelect()
                          const bookIds = [...selectedBookIds]

                          db?.books.bulkDelete(bookIds)
                          db?.covers.bulkDelete(bookIds)
                          db?.files.bulkDelete(bookIds)
                          void import('../bookAI/db').then(({ deleteBookAI }) =>
                            Promise.all(
                              bookIds.map((id) =>
                                deleteBookAI(id).catch(() => undefined),
                              ),
                            ),
                          )

                          const booksToDelete = selectedBooks.filter((b) =>
                            remoteFiles?.some((f) => f.name === b.name),
                          )

                          if (booksToDelete.length > 0) {
                            mutateRemoteFiles(
                              async (data) => {
                                try {
                                  const { dbx } = await import('../sync')
                                  await dbx.filesDeleteBatch({
                                    entries: booksToDelete.map((b) => ({
                                      path: `/files/${b.name}`,
                                    })),
                                  })
                                } catch (e) {
                                  console.warn('Dropbox delete failed:', e)
                                }
                                return data?.filter(
                                  (f) =>
                                    !booksToDelete.find(
                                      (b) => b.name === f.name,
                                    ),
                                )
                              },
                              { revalidate: false },
                            )
                          }
                        }}
                      >
                        <MdDeleteOutline size={15} />
                        {t('delete')} ({selectedBooks.length})
                      </Button>
                    </>
                  ) : (
                    <>
                      {/* Library Search */}
                      <div className="bg-surface1 border-outline-variant/60 focus-within:border-primary flex w-48 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 transition-colors sm:w-64">
                        <MdSearch size={16} className="text-outline shrink-0" />
                        <input
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder={t('search_placeholder')}
                          className="text-on-surface placeholder:text-outline/60 min-w-0 flex-1 bg-transparent text-xs outline-none"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            className="text-outline hover:text-on-surface"
                          >
                            <MdClose size={14} />
                          </button>
                        )}
                      </div>

                      {/* Sort */}
                      <div className="bg-surface1 border-outline-variant/60 flex items-center gap-1 rounded-xl border px-2 py-1.5">
                        <MdSort size={15} className="text-outline shrink-0" />
                        <select
                          value={sortBy}
                          onChange={(e) => setSortBy(e.target.value as SortBy)}
                          className="text-on-surface-variant bg-transparent pr-1 text-xs outline-none"
                        >
                          <option value="recent">{t('sort.recent')}</option>
                          <option value="newest">{t('sort.newest')}</option>
                          <option value="title">{t('sort.title')}</option>
                        </select>
                      </div>

                      {/* Grid / List View Switcher */}
                      <div className="bg-surface1 border-outline-variant/60 flex items-center rounded-xl border p-0.5">
                        <button
                          type="button"
                          title={t('view.grid')}
                          onClick={() => setViewLayout('grid')}
                          className={clsx(
                            'rounded-lg p-1 transition-colors',
                            viewLayout === 'grid'
                              ? 'bg-primary-container text-on-primary-container'
                              : 'text-outline hover:text-on-surface',
                          )}
                        >
                          <MdGridView size={16} />
                        </button>
                        <button
                          type="button"
                          title={t('view.list')}
                          onClick={() => setViewLayout('list')}
                          className={clsx(
                            'rounded-lg p-1 transition-colors',
                            viewLayout === 'list'
                              ? 'bg-primary-container text-on-primary-container'
                              : 'text-outline hover:text-on-surface',
                          )}
                        >
                          <MdViewList size={16} />
                        </button>
                      </div>

                      {/* Batch Manage */}
                      <button
                        type="button"
                        onClick={toggleSelect}
                        className="bg-surface1 border-outline-variant/60 text-on-surface-variant hover:text-on-surface rounded-xl border px-2.5 py-1.5 text-xs transition-colors"
                      >
                        {t('select')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Books Display: Empty State / Grid / Academic List */}
          {books.length === 0 ? (
            <div className="space-y-6 py-8">
              <div className="border-outline-variant/70 bg-surface1 mx-auto flex max-w-2xl flex-col items-center rounded-3xl border border-dashed px-8 py-14 text-center">
                <div className="bg-primary-container/80 text-on-primary-container mb-5 flex h-16 w-16 items-center justify-center rounded-2xl shadow-sm">
                  <MdAutoStories size={34} />
                </div>
                <h2 className="text-on-surface text-2xl font-semibold tracking-tight">
                  {t('empty.title')}
                </h2>
                <p className="text-on-surface-variant mt-2.5 max-w-md text-sm leading-relaxed">
                  {t('empty.subtitle')}
                </p>
                <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                  <Button className="relative overflow-hidden px-5 py-2.5">
                    <input
                      type="file"
                      accept="application/epub+zip,application/epub,application/zip,application/pdf"
                      className="absolute inset-0 cursor-pointer opacity-0"
                      onChange={(e) => {
                        const files = e.target.files
                        if (files) handleFiles(files)
                        e.target.value = ''
                      }}
                      multiple
                    />
                    <MdFileUpload size={18} />
                    {t('import')}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      fetchBook(
                        'https://epubtest.org/books/Fundamental-Accessibility-Tests-Basic-Functionality-v1.0.0.epub',
                      )
                    }}
                  >
                    {t('download_sample_book')}
                  </Button>
                </div>
              </div>

              {/* Quick Built-in Dictionaries Preview Cards */}
              <div className="mx-auto grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => {
                    setDictionaryJump({ dictId: 'lacan-evans' })
                    setAction('dictionary')
                  }}
                  className="bg-surface1 border-outline-variant/50 hover:border-primary/50 flex items-center gap-3 rounded-2xl border p-4 text-left transition-all"
                >
                  <div className="bg-primary-container text-on-primary-container flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
                    <MdMenuBook size={20} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-on-surface truncate text-sm font-medium">
                      拉康精神分析介绍性辞典
                    </div>
                    <div className="text-outline text-xs">
                      迪伦·埃文斯 · 185 词条 · 离线秒查
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDictionaryJump({ dictId: 'western-phil' })
                    setAction('dictionary')
                  }}
                  className="bg-surface1 border-outline-variant/50 hover:border-primary/50 flex items-center gap-3 rounded-2xl border p-4 text-left transition-all"
                >
                  <div className="bg-secondary-container text-on-secondary-container flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
                    <MdMenuBook size={20} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-on-surface truncate text-sm font-medium">
                      西方哲学英汉对照辞典
                    </div>
                    <div className="text-outline text-xs">
                      布宁 / 余纪元 · 2,787 双语词条
                    </div>
                  </div>
                </button>
              </div>
            </div>
          ) : filteredBooks.length === 0 ? (
            <div className="text-on-surface-variant py-16 text-center text-sm">
              {t('no_results')}
            </div>
          ) : viewLayout === 'list' ? (
            <div className="bg-surface1 border-outline-variant/50 divide-outline-variant/30 divide-y overflow-hidden rounded-2xl border">
              {filteredBooks.map((book) => (
                <BookListRow
                  key={book.id}
                  book={book}
                  cover={coverMap.get(book.id)}
                  synced={remoteFileNameSet.has(book.name)}
                  select={select}
                  selected={has(book.id)}
                  loading={loading === book.id}
                  onOpen={() => openBook(book)}
                  toggle={toggle}
                />
              ))}
            </div>
          ) : (
            <ul
              className="grid gap-x-5 gap-y-7 sm:gap-x-6 sm:gap-y-8"
              style={{
                gridTemplateColumns: 'repeat(auto-fill, minmax(146px, 1fr))',
              }}
            >
              {filteredBooks.map((book) => (
                <BookCard
                  key={book.id}
                  book={book}
                  cover={coverMap.get(book.id)}
                  synced={remoteFileNameSet.has(book.name)}
                  select={select}
                  selected={has(book.id)}
                  loading={loading === book.id}
                  onOpen={() => openBook(book)}
                  toggle={toggle}
                />
              ))}
            </ul>
          )}
        </div>
      </main>
    </DropZone>
  )
}

interface HeroSpotlightProps {
  book: BookRecord
  cover?: CoverRecord['cover']
  onResume: () => void
  onOpenDict: () => void
}

const HeroSpotlight: React.FC<HeroSpotlightProps> = ({
  book,
  cover,
  onResume,
  onOpenDict,
}) => {
  const t = useTranslation('home')
  const tAll = useTranslation()
  const isPdf = book.type === 'pdf' || book.name.toLowerCase().endsWith('.pdf')
  const displayName = book.name.replace(/\.(epub|pdf)$/i, '')
  const creator = book.metadata?.creator
  const percent =
    book.percentage !== undefined
      ? Math.max(0, Math.min(100, Math.round(book.percentage * 100)))
      : 0
  const noteCount = book.annotations?.length ?? 0
  const lastRead = formatRelativeTime(book.updatedAt ?? book.createdAt)

  return (
    <section className="bg-surface1 border-outline-variant/50 shadow-1 relative overflow-hidden rounded-3xl border p-5 sm:p-6">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        {/* Elevated 2:3 Book Cover with Spine Sheen */}
        <button
          type="button"
          onClick={onResume}
          className="border-outline-variant/60 bg-surface2 shadow-2 group relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-xl border transition-transform duration-200 hover:-translate-y-0.5 sm:w-28"
        >
          {cover ? (
            <img
              src={cover}
              alt={displayName}
              className="h-full w-full object-cover"
              draggable={false}
            />
          ) : (
            <div className="from-primary-container/80 via-surface2 to-secondary-container/70 flex h-full w-full flex-col justify-between bg-gradient-to-br p-2.5 text-left">
              <span className="text-primary">
                {isPdf ? (
                  <MdPictureAsPdf size={20} />
                ) : (
                  <RiBook2Line size={20} />
                )}
              </span>
              <span className="line-clamp-3 text-[11px] font-semibold leading-tight">
                {displayName}
              </span>
            </div>
          )}
          <div className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/20 to-transparent" />
        </button>

        {/* Editorial Metadata & Progress */}
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-primary font-semibold uppercase tracking-wide">
              {t('hero.continue')}
            </span>
            <span className="bg-surface-variant text-on-surface-variant rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium">
              {isPdf ? 'PDF' : 'EPUB'}
            </span>
            {lastRead && <span className="text-outline">· {lastRead}</span>}
            {noteCount > 0 && (
              <span className="text-outline inline-flex items-center gap-0.5">
                · <MdBookmarkBorder size={13} /> {noteCount}
              </span>
            )}
          </div>

          <h2
            className="text-on-surface line-clamp-2 cursor-pointer text-lg font-semibold leading-snug tracking-tight hover:underline sm:text-xl"
            onClick={onResume}
            title={displayName}
          >
            {displayName}
          </h2>

          {creator && (
            <div className="text-on-surface-variant truncate text-xs">
              {creator}
            </div>
          )}

          {/* Reading Progress Bar */}
          <div className="flex max-w-md items-center gap-3 pt-1">
            <div className="bg-surface-variant h-1.5 flex-1 overflow-hidden rounded-full">
              <div
                className="bg-primary h-full rounded-full transition-all"
                style={{ width: `${Math.max(percent, 2)}%` }}
              />
            </div>
            <span className="text-on-surface-variant shrink-0 font-mono text-xs font-medium tabular-nums">
              {percent}%
            </span>
          </div>
        </div>

        {/* Hero CTAs */}
        <div className="flex shrink-0 flex-row gap-2 sm:flex-col">
          <Button onClick={onResume} className="px-4 py-2">
            <span>{tAll('shell.resume_reading')}</span>
            <MdArrowForward size={16} />
          </Button>
          <Button variant="secondary" compact onClick={onOpenDict}>
            <MdMenuBook size={15} />
            <span>{tAll('dictionary.title')}</span>
          </Button>
        </div>
      </div>
    </section>
  )
}

interface BookItemProps {
  book: BookRecord
  cover?: CoverRecord['cover']
  synced?: boolean
  select?: boolean
  selected?: boolean
  loading?: boolean
  onOpen: () => void
  toggle: (id: string) => void
}

const BookCard: React.FC<BookItemProps> = React.memo(function BookCard({
  book,
  cover,
  synced,
  select,
  selected,
  loading,
  onOpen,
  toggle,
}) {
  const isPdf = book.type === 'pdf' || book.name.toLowerCase().endsWith('.pdf')
  const displayName = book.name.replace(/\.(epub|pdf)$/i, '')
  const creator = book.metadata?.creator
  const percent =
    book.percentage !== undefined
      ? Math.max(0, Math.min(100, Math.round(book.percentage * 100)))
      : undefined

  const Icon = selected ? MdCheckBox : MdCheckBoxOutlineBlank

  return (
    <li className="book-card-item group flex flex-col">
      <div
        role="button"
        tabIndex={0}
        className={clsx(
          'border-outline-variant/50 bg-surface2 shadow-1 relative aspect-[2/3] overflow-hidden rounded-xl border transition-transform duration-150 hover:-translate-y-1',
          selected && 'ring-primary ring-2 ring-offset-2',
        )}
        onClick={() => (select ? toggle(book.id) : onOpen())}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            select ? toggle(book.id) : onOpen()
          }
        }}
      >
        {cover ? (
          <img
            src={cover}
            alt={displayName}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="from-primary-container/70 via-surface2 to-secondary-container/60 flex h-full w-full flex-col justify-between bg-gradient-to-br p-3.5">
            <div className="text-primary/80">
              {isPdf ? <MdPictureAsPdf size={22} /> : <RiBook2Line size={22} />}
            </div>
            <div className="line-clamp-4 text-on-surface text-[13px] font-semibold leading-snug">
              {displayName}
            </div>
            <div className="text-outline truncate text-[11px]">
              {creator || (isPdf ? 'PDF' : 'EPUB')}
            </div>
          </div>
        )}

        {/* Realistic subtle book spine crease */}
        <div className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/20 to-transparent" />

        {/* Format Pill (no GPU backdrop-blur for 60fps bookshelf scroll) */}
        <div
          className={clsx(
            'absolute left-2.5 top-2 rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wide',
            isPdf ? 'bg-red-700/90 text-white' : 'bg-neutral-900/80 text-white',
          )}
        >
          {isPdf ? 'PDF' : 'EPUB'}
        </div>

        {/* Progress Pill */}
        {percent !== undefined && percent > 0 && (
          <div className="absolute right-2 top-2 rounded-md bg-neutral-900/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white">
            {percent}%
          </div>
        )}

        {/* Selection Checkbox */}
        {select && (
          <div className="bg-surface/90 shadow-1 absolute bottom-2 right-2 rounded-md p-0.5">
            <Icon
              size={22}
              className={clsx(selected ? 'text-primary' : 'text-outline')}
            />
          </div>
        )}

        {/* Bottom Reading Progress Line */}
        {loading ? (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-black/20">
            <div className="progress-bit bg-primary h-full w-[15%]" />
          </div>
        ) : (
          percent !== undefined &&
          percent > 0 && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-black/20">
              <div
                className="bg-primary h-full"
                style={{ width: `${percent}%` }}
              />
            </div>
          )
        )}
      </div>

      <div className="mt-2.5 flex items-start gap-1.5 px-0.5">
        {synced && (
          <MdCheckCircle className="text-primary mt-0.5 shrink-0" size={13} />
        )}
        <div className="min-w-0 flex-1">
          <div
            className="line-clamp-2 text-on-surface text-[13px] font-medium leading-snug"
            title={displayName}
          >
            {displayName}
          </div>
          {creator && (
            <div
              className="text-outline mt-0.5 truncate text-[11px]"
              title={creator}
            >
              {creator}
            </div>
          )}
        </div>
      </div>
    </li>
  )
})

const BookListRow: React.FC<BookItemProps> = React.memo(function BookListRow({
  book,
  cover,
  select,
  selected,
  onOpen,
  toggle,
}) {
  const isPdf = book.type === 'pdf' || book.name.toLowerCase().endsWith('.pdf')
  const displayName = book.name.replace(/\.(epub|pdf)$/i, '')
  const creator = book.metadata?.creator
  const percent =
    book.percentage !== undefined
      ? Math.max(0, Math.min(100, Math.round(book.percentage * 100)))
      : 0
  const noteCount = book.annotations?.length ?? 0
  const lastRead = formatRelativeTime(book.updatedAt ?? book.createdAt)
  const Icon = selected ? MdCheckBox : MdCheckBoxOutlineBlank

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => (select ? toggle(book.id) : onOpen())}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          select ? toggle(book.id) : onOpen()
        }
      }}
      className={clsx(
        'book-row-item hover:bg-on-surface/5 group flex cursor-pointer items-center gap-3.5 px-4 py-3 transition-colors',
        selected && 'bg-primary-container/30',
      )}
    >
      {select && (
        <Icon
          size={20}
          className={clsx(
            'shrink-0',
            selected ? 'text-primary' : 'text-outline',
          )}
        />
      )}

      {/* Mini Book Cover */}
      <div className="border-outline-variant/50 bg-surface2 relative aspect-[2/3] w-9 shrink-0 overflow-hidden rounded-md border">
        {cover ? (
          <img
            src={cover}
            alt={displayName}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="text-primary/80 flex h-full w-full items-center justify-center">
            {isPdf ? <MdPictureAsPdf size={18} /> : <RiBook2Line size={18} />}
          </div>
        )}
      </div>

      {/* Full Untruncated Academic Title & Author */}
      <div className="min-w-0 flex-1">
        <div className="text-on-surface group-hover:text-primary text-[13.5px] font-medium leading-snug">
          {displayName}
        </div>
        <div className="text-outline mt-0.5 flex flex-wrap items-center gap-2 text-[11px]">
          <span
            className={clsx(
              'rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold',
              isPdf
                ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                : 'bg-primary/10 text-primary',
            )}
          >
            {isPdf ? 'PDF' : 'EPUB'}
          </span>
          {creator && <span className="truncate">{creator}</span>}
          {noteCount > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <MdBookmarkBorder size={12} /> {noteCount}
            </span>
          )}
          {lastRead && <span>· {lastRead}</span>}
        </div>
      </div>

      {/* Progress Meter */}
      <div className="hidden w-28 shrink-0 items-center gap-2 sm:flex">
        <div className="bg-surface-variant h-1.5 flex-1 overflow-hidden rounded-full">
          <div
            className="bg-primary h-full rounded-full"
            style={{ width: `${percent}%` }}
          />
        </div>
        <span className="text-outline w-8 text-right font-mono text-[11px] tabular-nums">
          {percent}%
        </span>
      </div>
    </div>
  )
})
