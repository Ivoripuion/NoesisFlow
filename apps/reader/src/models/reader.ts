import { debounce } from '@github/mini-throttle/decorators'
import { IS_SERVER } from '@literal-ui/hooks'
import React from 'react'
import { v4 as uuidv4 } from 'uuid'
import { proxy, ref, snapshot, useSnapshot } from 'valtio'

import type { Rendition, Location, Book } from '@flow/epubjs'
import Navigation, { NavItem } from '@flow/epubjs/types/navigation'
import type { DisplayedLocation } from '@flow/epubjs/types/rendition'
import Section from '@flow/epubjs/types/section'

import {
  Annotation,
  AnnotationColor,
  AnnotationType,
  PdfRect,
} from '../annotation'
import type { BookSectionText } from '../bookAI/types'
import { BookRecord, db } from '../db'
import { fileToEpub } from '../file'
import { defaultStyle } from '../styles'
import { parsePdfPageTarget } from '../utils/pdfSelection'
import { createPdfDocumentParams, loadPdfjs } from '../utils/pdfjsConfig'
import { normalizeExtractedText } from '../utils/textNormalize'

import { dfs, find, INode } from './tree'

function updateIndex(array: any[], deletedItemIndex: number) {
  const last = array.length - 1
  return deletedItemIndex > last ? last : deletedItemIndex
}

async function loadWithConcurrency<T>(
  items: T[],
  limit: number,
  load: (item: T) => unknown,
): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      if (index >= items.length) return
      await load(items[index]!)
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  )
}

export function compareHref(
  sectionHref: string | undefined,
  navitemHref: string | undefined,
) {
  if (sectionHref && navitemHref) {
    const [target] = navitemHref.split('#')

    return (
      sectionHref.endsWith(target!) ||
      // fix for relative nav path `../Text/example.html`
      target?.endsWith(sectionHref)
    )
  }
}

function compareDefinition(d1: string, d2: string) {
  return d1.toLowerCase() === d2.toLowerCase()
}

export interface INavItem extends NavItem, INode {
  subitems?: INavItem[]
}

export interface IMatch extends INode {
  excerpt: string
  description?: string
  cfi?: string
  subitems?: IMatch[]
}

export interface ISection extends Section {
  length: number
  images: string[]
  navitem?: INavItem
}

interface TimelineItem {
  location: Location
  timestamp: number
}

class BaseTab {
  constructor(public readonly id: string, public readonly title = id) {}

  get isBook(): boolean {
    return this instanceof BookTab
  }

  get isPage(): boolean {
    return this instanceof PageTab
  }

  get isPdf(): boolean {
    return this instanceof PdfTab
  }
}

// https://github.com/pmndrs/valtio/blob/92f3311f7f1a9fe2a22096cd30f9174b860488ed/src/vanilla.ts#L6
type AsRef = { $$valtioRef: true }

export class BookTab extends BaseTab {
  epub?: Book
  iframe?: Window & AsRef
  rendition?: Rendition & { manager?: any }
  nav?: Navigation
  locationToReturn?: Location
  section?: ISection
  sections?: ISection[]
  results?: IMatch[]
  activeResultID?: string
  rendered = false

  get container() {
    return this?.rendition?.manager?.container as HTMLDivElement | undefined
  }

  timeline: TimelineItem[] = []
  get location() {
    return this.timeline[0]?.location
  }

  display(target?: string, returnable = true) {
    this.rendition?.display(target)
    if (returnable) this.showPrevLocation()
  }
  async displayFromSelector(
    selector: string,
    section: ISection,
    returnable = true,
  ) {
    if (!section.document) {
      if (!this.epub) {
        this.display(section.href, returnable)
        return
      }
      try {
        await section.load(this.epub.load.bind(this.epub))
      } catch {
        this.display(section.href, returnable)
        return
      }
    }

    try {
      const el = section.document?.querySelector(selector)
      if (el) this.display(section.cfiFromElement(el), returnable)
    } catch {
      this.display(section.href, returnable)
    }
  }
  prev() {
    this.rendition?.prev()
    // avoid content flash
    if (this.container?.scrollLeft === 0 && !this.location?.atStart) {
      this.rendered = false
    }
  }
  next() {
    this.rendition?.next()
  }

  updateBook(changes: Partial<BookRecord>) {
    changes = {
      ...changes,
      updatedAt: Date.now(),
    }
    // don't wait promise resolve to make valtio batch updates
    this.book = { ...this.book, ...changes }
    db?.books.update(this.book.id, changes)
  }

  annotationRange?: Range
  setAnnotationRange(cfi: string) {
    const range = this.view?.contents.range(cfi)
    if (range) this.annotationRange = ref(range)
  }

  define(def: string[]) {
    this.updateBook({ definitions: [...this.book.definitions, ...def] })
  }
  undefine(def: string) {
    this.updateBook({
      definitions: this.book.definitions.filter(
        (d) => !compareDefinition(d, def),
      ),
    })
  }
  isDefined(def: string) {
    return this.book.definitions.some((d) => compareDefinition(d, def))
  }

  rangeToCfi(range: Range) {
    return this.view.contents.cfiFromRange(range)
  }
  putAnnotation(
    type: AnnotationType,
    cfi: string,
    color: AnnotationColor,
    text: string,
    notes?: string,
  ) {
    const spine = this.section
    if (!spine?.navitem) return

    const i = this.book.annotations.findIndex((a) => a.cfi === cfi)
    let annotation = this.book.annotations[i]

    const now = Date.now()
    if (!annotation) {
      annotation = {
        id: uuidv4(),
        bookId: this.book.id,
        cfi,
        spine: {
          index: spine.index,
          title: spine.navitem.label,
        },
        createAt: now,
        updatedAt: now,
        type,
        color,
        notes,
        text,
      }

      this.updateBook({
        // DataCloneError: Failed to execute 'put' on 'IDBObjectStore': #<Object> could not be cloned.
        annotations: [...snapshot(this.book.annotations), annotation],
      })
    } else {
      annotation = {
        ...this.book.annotations[i]!,
        type,
        updatedAt: now,
        color,
        notes,
        text,
      }
      this.book.annotations.splice(i, 1, annotation)
      this.updateBook({
        annotations: [...snapshot(this.book.annotations)],
      })
    }
  }
  removeAnnotation(cfi: string) {
    return this.updateBook({
      annotations: snapshot(this.book.annotations).filter((a) => a.cfi !== cfi),
    })
  }

  keyword = ''
  setKeyword(keyword: string) {
    if (this.keyword === keyword) return
    this.keyword = keyword
    this.onKeywordChange()
  }

  // only use throttle/debounce for side effects
  @debounce(1000)
  async onKeywordChange() {
    this.results = await this.search()
  }

  get totalLength() {
    return this.sections?.reduce((acc, s) => acc + s.length, 0) ?? 0
  }

  toggle(id: string) {
    const item = find(this.nav?.toc, id) as INavItem
    if (item) item.expanded = !item.expanded
  }

  toggleResult(id: string) {
    const item = find(this.results, id)
    if (item) item.expanded = !item.expanded
  }

  showPrevLocation() {
    this.locationToReturn = this.location
  }

  hidePrevLocation() {
    this.locationToReturn = undefined
  }

  mapSectionToNavItem(sectionHref: string) {
    let navItem: NavItem | undefined
    this.nav?.toc.forEach((item) =>
      dfs(item as NavItem, (i) => {
        if (compareHref(sectionHref, i.href)) navItem ??= i
      }),
    )
    return navItem
  }

  get currentHref() {
    return this.location?.start.href
  }

  get currentNavItem() {
    return this.section?.navitem
  }

  get view() {
    return this.rendition?.manager?.views?._views?.[0]
  }

  getNavPath(navItem = this.currentNavItem) {
    const path: INavItem[] = []

    if (this.nav) {
      while (navItem) {
        path.unshift(navItem)
        const parentId = navItem.parent
        if (!parentId) {
          navItem = undefined
        } else {
          const index = this.nav.tocById[parentId]!
          navItem = this.nav.getByIndex(parentId, index, this.nav.toc)
        }
      }
    }

    return path
  }

  searchInSection(keyword = this.keyword, section = this.section) {
    if (!section?.document) return

    const subitems = section.find(keyword) as unknown as IMatch[]
    if (!subitems.length) return

    const navItem = section.navitem
    if (navItem) {
      const path = this.getNavPath(navItem)
      path.pop()
      return {
        id: navItem.href,
        excerpt: navItem.label,
        description: path.map((i) => i.label).join(' / '),
        subitems: subitems.map((i) => ({ ...i, id: i.cfi! })),
        expanded: true,
      }
    }
  }

  search(keyword = this.keyword) {
    // avoid blocking input
    return new Promise<IMatch[] | undefined>((resolve) => {
      requestIdleCallback(async () => {
        if (!keyword) {
          resolve(undefined)
          return
        }

        const results: IMatch[] = []
        const sections = this.sections
        if (!sections) {
          resolve(results)
          return
        }

        for (const section of sections) {
          let loadedForSearch = false

          // Far sections are unloaded to save memory; reload one at a time.
          if (!section.document) {
            if (!this.epub) continue
            try {
              await section.load(this.epub.load.bind(this.epub))
              loadedForSearch = true
            } catch {
              continue
            }
          }

          const result = this.searchInSection(keyword, section)
          if (result) results.push(result)

          if (loadedForSearch) section.unload()
        }

        resolve(results)
      })
    })
  }

  private _sectionsWarmed = false

  private warmSections() {
    void import('../bookAI/text')
      .then(({ getBookSections }) => {
        // Extract every section's text before releasing DOMs. The text cache
        // is also what the AI chat/digest use afterwards.
        const run = () => {
          getBookSections(this)
          this._sectionsWarmed = true
          if (this.section) this.releaseSections(this.section.index)
        }
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(run)
        } else {
          setTimeout(run, 0)
        }
      })
      .catch(() => undefined)
  }

  /** Keep the visible section and its neighbors; unload the rest. */
  private releaseSections(centerIndex: number) {
    if (!this._sectionsWarmed) return
    const sections = this.sections
    if (!sections) return

    const keep = new Set([centerIndex - 1, centerIndex, centerIndex + 1])
    for (const section of sections) {
      if (!keep.has(section.index) && section.document) {
        section.unload()
      }
    }
  }

  private _el?: HTMLDivElement
  onRender?: () => void
  async render(el: HTMLDivElement) {
    if (el === this._el) return
    this._el = ref(el)

    const file = await db?.files.get(this.book.id)
    if (!file) return

    this.epub = ref(await fileToEpub(file.file))

    this.epub.loaded.navigation.then((nav) => {
      this.nav = nav
    })
    this.epub.loaded.spine.then((spine: any) => {
      const sections = spine.spineItems as ISection[]
      // https://github.com/futurepress/epub.js/issues/887#issuecomment-700736486
      // Limit concurrency: `Promise.all` on every spine item can spike CPU
      // and memory when opening a large book.
      loadWithConcurrency(sections, 4, (section) =>
        section.load(this.epub?.load.bind(this.epub)),
      ).then(() => {
        sections.forEach((s) => {
          s.length = s.document.body.textContent?.length ?? 0
          s.images = [...s.document.querySelectorAll('img')].map((el) => el.src)
          this.epub!.loaded.navigation.then(() => {
            s.navitem = this.mapSectionToNavItem(s.href)
          })
        })
        this.sections = ref(sections)
        this.warmSections()
      })
    })
    this.rendition = ref(
      this.epub.renderTo(el, {
        width: '100%',
        height: '100%',
        allowScriptedContent: true,
      }),
    )
    this.rendition.display(
      this.location?.start.cfi ?? this.book.cfi ?? undefined,
    )
    this.rendition.themes.default(defaultStyle)
    this.rendition.hooks.render.register(() => {
      this.onRender?.()
    })

    this.rendition.on('relocated', (loc: Location) => {
      this.rendered = true
      this.timeline.unshift({
        location: loc,
        timestamp: Date.now(),
      })

      // calculate percentage
      if (this.sections) {
        const start = loc.start
        const i = this.sections.findIndex((s) => s.href === start.href)
        const previousSectionsLength = this.sections
          .slice(0, i)
          .reduce((acc, s) => acc + s.length, 0)
        const previousSectionsPercentage =
          previousSectionsLength / this.totalLength
        const currentSectionPercentage =
          this.sections[i]!.length / this.totalLength
        const displayedPercentage = start.displayed.page / start.displayed.total

        const percentage =
          previousSectionsPercentage +
          currentSectionPercentage * displayedPercentage

        this.updateBook({ cfi: start.cfi, percentage })
      }
    })

    this.rendition.on('rendered', (section: ISection, view: any) => {
      this.section = ref(section)
      this.iframe = ref(view.window as Window)
      this.releaseSections(section.index)
    })
  }

  constructor(public book: BookRecord) {
    super(book.id, book.name)

    // don't subscribe `db.books` in `constructor`, it will
    // 1. update the unproxied instance, which is not reactive
    // 2. update unnecessary state (e.g. percentage) of all tabs with the same book
  }
}

class PageTab extends BaseTab {
  constructor(public readonly Component: React.FC<any>) {
    super(Component.displayName ?? 'untitled')
  }
}

interface PdfTextCache {
  pageText: Map<number, string>
  inflight: Map<number, Promise<string>>
  searchGen: number
  sections?: BookSectionText[]
  sectionsCount: number
}

// Caches live outside the Valtio proxy: instance fields would be proxied and
// awaiting a proxied Promise / mutating a proxied Map is unsafe.
const pdfTextCaches = new WeakMap<object, PdfTextCache>()
function getPdfTextCache(tab: object): PdfTextCache {
  let cache = pdfTextCaches.get(tab)
  if (!cache) {
    cache = {
      pageText: new Map(),
      inflight: new Map(),
      searchGen: 0,
      sectionsCount: 0,
    }
    pdfTextCaches.set(tab, cache)
  }
  return cache
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: 100 })
    } else {
      setTimeout(resolve, 0)
    }
  })
}

export class PdfTab extends BaseTab {
  pdf?: any // PDFDocumentProxy
  currentPage = 1
  totalPages = 0
  rendered = false
  /** Optional 1-based page requested via URL (`?page=N`) before PDF loads */
  pendingInitialPage?: number

  // Mirrors BookTab's surface so shared viewlets can consume either tab type.
  nav?: Navigation
  sections?: ISection[]
  results?: IMatch[]
  activeResultID?: string
  locationToReturn?: Location
  timeline: TimelineItem[] = []
  keyword = ''
  container?: HTMLDivElement

  // zoom / fit / layout
  scale = 1
  fitMode: 'page' | 'width' | 'custom' = 'page'
  spread: 'single' | 'double' = 'single'
  viewMode: 'paged' | 'scroll' = 'paged'
  rotation: 0 | 90 | 180 | 270 = 0
  cropMargins = false
  /** KOReader-style WASM scan enhancement: ink darkening gamma (1.0 = off, 1.4..2.4) */
  scanGamma = 1.0
  /** KOReader-style WASM scan enhancement: gray background dewatermarking (0 = off, 15..55) */
  scanWhiteClip = 0
  lastFlipDir: -1 | 0 | 1 = 0
  jumpBackStack: number[] = []
  jumpForwardStack: number[] = []
  private _el?: HTMLDivElement
  private _containerWidth = 0
  private _containerHeight = 0
  private _fitGen = 0

  get fitWidth() {
    return this.fitMode === 'width'
  }

  constructor(public book: BookRecord) {
    super(book.id, book.name)
    const saved = book.configuration?.pdf
    if (saved) {
      if (saved.fitMode) this.fitMode = saved.fitMode
      if (saved.scale && saved.scale >= 0.25 && saved.scale <= 5) {
        this.scale = saved.scale
      }
      if (saved.viewMode) this.viewMode = saved.viewMode
      if (saved.spread) this.spread = saved.spread
      if (
        saved.rotation === 0 ||
        saved.rotation === 90 ||
        saved.rotation === 180 ||
        saved.rotation === 270
      ) {
        this.rotation = saved.rotation
      }
      if (typeof saved.cropMargins === 'boolean') {
        this.cropMargins = saved.cropMargins
      }
      if (typeof saved.scanGamma === 'number') {
        this.scanGamma = Math.max(1.0, Math.min(2.6, saved.scanGamma))
      }
      if (typeof saved.scanWhiteClip === 'number') {
        this.scanWhiteClip = Math.max(0, Math.min(70, saved.scanWhiteClip))
      }
    }
  }

  get location(): Location | undefined {
    if (!this.totalPages) return undefined
    const page = this.currentPage
    const total = this.totalPages
    const start: DisplayedLocation = {
      index: page - 1,
      href: `page:${page}`,
      cfi: `page:${page}`,
      location: page,
      percentage: (page - 1) / total,
      displayed: { page, total },
    }
    return {
      start,
      end: { ...start, displayed: { ...start.displayed } },
      atStart: page <= 1,
      atEnd: page >= total,
    }
  }

  get currentHref() {
    return this.totalPages ? `page:${this.currentPage}` : undefined
  }

  get section(): ISection | undefined {
    return this.sections?.[this.currentPage - 1]
  }

  get currentNavItem(): INavItem | undefined {
    return this.navItemForPage(this.currentPage)
  }

  get totalLength() {
    return this.totalPages
  }

  private get pageStep() {
    return this.viewMode === 'paged' && this.spread === 'double' ? 2 : 1
  }

  prev() {
    if (this.currentPage > 1) {
      this.lastFlipDir = -1
      this.goToPage(Math.max(1, this.currentPage - this.pageStep))
    }
  }

  next() {
    if (this.currentPage < this.totalPages) {
      this.lastFlipDir = 1
      const step = this.pageStep
      const next = this.currentPage + step
      if (step === 2 && next > this.totalPages) {
        if (this.currentPage < this.totalPages) {
          this.goToPage(this.totalPages)
        }
      } else {
        this.goToPage(next)
      }
    }
  }

  goToPage(pageNum: number) {
    let next = Math.max(1, Math.min(pageNum, this.totalPages || 1))
    // Keep double-page spread aligned to odd left pages (1-2, 3-4, ...)
    if (
      this.viewMode === 'paged' &&
      this.spread === 'double' &&
      next > 1 &&
      next % 2 === 0
    ) {
      next = next - 1
    }
    const changed = next !== this.currentPage
    this.currentPage = next
    this.updateBook({
      percentage: this.totalPages ? (next - 1) / this.totalPages : 0,
    })
    if (changed && this.location) {
      this.timeline.unshift({ location: this.location, timestamp: Date.now() })
      if (this.timeline.length > 100) this.timeline.length = 100
    }
  }

  updateBook(changes: Partial<BookRecord>) {
    changes = { ...changes, updatedAt: Date.now() }
    this.book = { ...this.book, ...changes }
    db?.books.update(this.book.id, changes)
  }

  display(target?: string, returnable = true) {
    if (!target) return
    const page = parsePdfPageTarget(target)
    if (!page) return
    const originPage = this.currentPage
    if (returnable && originPage !== page && this.totalPages > 0) {
      this.showPrevLocation()
      this.jumpBackStack.push(originPage)
      if (this.jumpBackStack.length > 50) this.jumpBackStack.shift()
      this.jumpForwardStack = []
    }
    this.lastFlipDir = 0
    this.goToPage(page)
  }

  async displayFromSelector(
    selector: string,
    section: ISection,
    returnable = true,
  ) {
    const page =
      parsePdfPageTarget(section?.href ?? '') ?? parsePdfPageTarget(selector)
    if (page) this.display(`page:${page}`, returnable)
  }

  showPrevLocation() {
    this.locationToReturn = this.location
  }

  hidePrevLocation() {
    this.locationToReturn = undefined
  }

  goBack() {
    const prevPage = this.jumpBackStack.pop()
    if (prevPage === undefined) return
    this.jumpForwardStack.push(this.currentPage)
    this.lastFlipDir = 0
    this.goToPage(prevPage)
  }

  goForward() {
    const nextPage = this.jumpForwardStack.pop()
    if (nextPage === undefined) return
    this.jumpBackStack.push(this.currentPage)
    this.lastFlipDir = 0
    this.goToPage(nextPage)
  }

  define(def: string[]) {
    this.updateBook({ definitions: [...this.book.definitions, ...def] })
  }
  undefine(def: string) {
    this.updateBook({
      definitions: this.book.definitions.filter(
        (d) => !compareDefinition(d, def),
      ),
    })
  }
  isDefined(def: string) {
    return this.book.definitions.some((d) => compareDefinition(d, def))
  }

  toggle(id: string) {
    const item = find(this.nav?.toc, id) as INavItem
    if (item) item.expanded = !item.expanded
  }

  toggleResult(id: string) {
    const item = find(this.results, id)
    if (item) item.expanded = !item.expanded
  }

  mapSectionToNavItem(sectionHref: string) {
    let navItem: NavItem | undefined
    this.nav?.toc.forEach((item) =>
      dfs(item as INavItem, (i) => {
        if (compareHref(sectionHref, i.href)) navItem ??= i
      }),
    )
    return navItem
  }

  getNavPath(navItem: INavItem | undefined = this.currentNavItem) {
    const path: INavItem[] = []
    if (!navItem) return path

    const index = new Map<string, INavItem>()
    this.nav?.toc.forEach((item) =>
      dfs(item as INavItem, (i) => index.set(i.id, i)),
    )

    while (navItem) {
      path.unshift(navItem)
      navItem = navItem.parent ? index.get(navItem.parent) : undefined
    }
    return path
  }

  private navItemForPage(page: number): INavItem | undefined {
    const toc = this.nav?.toc as INavItem[] | undefined
    if (!toc) return undefined

    let best: INavItem | undefined
    let bestPage = -1
    toc.forEach((item) =>
      dfs(item as INavItem, (i) => {
        const p = parsePdfPageTarget(i.href ?? '')
        if (p != null && p <= page && p > bestPage) {
          best = i
          bestPage = p
        }
      }),
    )
    return best
  }

  // ---- search ----

  setKeyword(keyword: string) {
    if (this.keyword === keyword) return
    this.keyword = keyword
    this.onKeywordChange()
  }

  @debounce(1000)
  async onKeywordChange() {
    this.results = await this.search()
  }

  search(keyword = this.keyword) {
    return new Promise<IMatch[] | undefined>((resolve) => {
      const run = async () => {
        const kw = keyword.trim()
        if (!kw) {
          resolve(undefined)
          return
        }
        if (!this.pdf) {
          resolve([])
          return
        }

        const cache = getPdfTextCache(this)
        const gen = ++cache.searchGen
        const lowerKw = kw.toLowerCase()
        const results: IMatch[] = []

        for (let p = 1; p <= this.totalPages; p++) {
          if (cache.searchGen !== gen) {
            resolve(results)
            return
          }
          const text = await this.getPageText(p)
          if (text) {
            const lower = text.toLowerCase()
            const subitems: IMatch[] = []
            let idx = lower.indexOf(lowerKw)
            while (idx !== -1 && subitems.length < 50) {
              const start = Math.max(0, idx - 30)
              const end = Math.min(text.length, idx + kw.length + 30)
              subitems.push({
                id: `p${p}-${idx}`,
                depth: 1,
                excerpt: text.slice(start, end).replace(/\s+/g, ' ').trim(),
                cfi: `page:${p}`,
              })
              idx = lower.indexOf(lowerKw, idx + lowerKw.length)
            }
            if (subitems.length) {
              results.push({
                id: `page:${p}`,
                excerpt: this.navItemForPage(p)?.label?.trim() || `Page ${p}`,
                description: '',
                depth: 0,
                expanded: true,
                subitems,
              })
            }
          }
          if (p % 8 === 0) await yieldToMain()
        }
        resolve(results)
      }

      if (typeof requestIdleCallback === 'function') requestIdleCallback(run)
      else setTimeout(run, 0)
    })
  }

  // ---- annotations ----

  putAnnotation(
    type: AnnotationType,
    locator: string,
    color: AnnotationColor,
    text: string,
    notes?: string,
    pdfRects?: PdfRect[],
  ) {
    const page = parsePdfPageTarget(locator) ?? this.currentPage
    const title = this.navItemForPage(page)?.label?.trim() || `Page ${page}`
    const annotations = snapshot(
      this.book.annotations ?? [],
    ) as unknown as Annotation[]
    const i = annotations.findIndex((a) => a.cfi === locator)
    const now = Date.now()
    const annotation: Annotation = {
      id: annotations[i]?.id ?? uuidv4(),
      bookId: this.book.id,
      cfi: locator,
      spine: { index: page, title },
      createAt: annotations[i]?.createAt ?? now,
      updatedAt: now,
      type,
      color,
      notes,
      text,
      pdfRects,
    }
    if (i > -1) annotations.splice(i, 1, annotation)
    else annotations.push(annotation)
    this.updateBook({ annotations })
  }

  removeAnnotation(locator: string) {
    this.updateBook({
      annotations: snapshot(this.book.annotations ?? []).filter(
        (a) => a.cfi !== locator,
      ),
    })
  }

  // ---- text extraction ----

  async getPageText(pageNum: number): Promise<string> {
    if (!this.pdf) return ''
    const cache = getPdfTextCache(this)
    const cached = cache.pageText.get(pageNum)
    if (cached !== undefined) return cached

    const inflight = cache.inflight.get(pageNum)
    if (inflight) return inflight

    const promise = (async () => {
      try {
        const page = await this.pdf.getPage(pageNum)
        const content = await page.getTextContent()
        const text = content.items
          .map((item: any) => ('str' in item ? item.str : ''))
          .join(' ')
        return normalizeExtractedText(text)
      } catch {
        return ''
      } finally {
        cache.inflight.delete(pageNum)
      }
    })()

    cache.inflight.set(pageNum, promise)
    const text = await promise
    cache.pageText.set(pageNum, text)
    return text
  }

  async getTextSections(
    fallbackLabel?: (zeroBasedIndex: number) => string,
    signal?: AbortSignal,
  ): Promise<BookSectionText[] | null> {
    if (!this.pdf || !this.totalPages) return null

    const cache = getPdfTextCache(this)
    if (cache.sections && cache.sectionsCount === this.totalPages) {
      return cache.sections
    }

    const sections: BookSectionText[] = []
    let totalChars = 0

    for (let p = 1; p <= this.totalPages; p++) {
      if (signal?.aborted) return null
      const text = await this.getPageText(p)
      totalChars += text.length
      const label =
        this.navItemForPage(p)?.label?.trim() ||
        fallbackLabel?.(p - 1) ||
        `Page ${p}`
      sections.push({
        index: p,
        href: `page:${p}`,
        label,
        text,
        lower: text.toLowerCase(),
      })
      if (p % 8 === 0) await yieldToMain()
    }

    if (totalChars === 0) return null
    cache.sections = sections
    cache.sectionsCount = this.totalPages
    return sections
  }

  // ---- zoom / fit / layout ----

  setContainer(el: HTMLDivElement) {
    this.container = ref(el)
  }

  setContainerSize(width: number, height: number) {
    if (
      Math.abs(width - this._containerWidth) < 2 &&
      Math.abs(height - this._containerHeight) < 2
    ) {
      return
    }
    this._containerWidth = width
    this._containerHeight = height
    if (this.fitMode !== 'custom') void this.applyFit()
  }

  setContainerWidth(width: number) {
    this.setContainerSize(width, this._containerHeight)
  }

  async applyFit() {
    if (!this.pdf || !this._containerWidth || this.fitMode === 'custom') return
    const gen = ++this._fitGen
    try {
      const page = await this.pdf.getPage(this.currentPage)
      if (gen !== this._fitGen) return
      const vp = page.getViewport({ scale: 1, rotation: this.rotation })
      const isDouble =
        this.viewMode === 'paged' &&
        this.spread === 'double' &&
        this.totalPages > 1
      const padX = isDouble ? 64 : 40
      const padY = 36
      const availW = Math.max(120, this._containerWidth - padX)
      const availH = Math.max(120, (this._containerHeight || 600) - padY)
      const totalPageW = isDouble ? vp.width * 2 + 12 : vp.width

      const widthScale = availW / totalPageW
      const pageScale = Math.min(widthScale, availH / vp.height)
      const next = this.fitMode === 'width' ? widthScale : pageScale
      this.scale = Math.max(0.25, Math.min(next, 5))
    } catch {
      // ignore
    }
  }

  private persistPdfConfig() {
    const prevCfg = snapshot(this.book.configuration ?? {})
    this.updateBook({
      configuration: {
        ...prevCfg,
        pdf: {
          scale: this.scale,
          fitMode: this.fitMode,
          viewMode: this.viewMode,
          spread: this.spread,
          rotation: this.rotation,
          cropMargins: this.cropMargins,
          scanGamma: this.scanGamma,
          scanWhiteClip: this.scanWhiteClip,
        },
      },
    })
  }

  rotateCW() {
    this.rotation = ((this.rotation + 90) % 360) as 0 | 90 | 180 | 270
    this.persistPdfConfig()
    if (this.fitMode !== 'custom') void this.applyFit()
  }

  toggleCropMargins() {
    this.cropMargins = !this.cropMargins
    this.persistPdfConfig()
    if (this.fitMode !== 'custom') void this.applyFit()
  }

  setScanEnhance(gamma: number, whiteClip: number) {
    this.scanGamma = Math.max(1.0, Math.min(2.6, Number(gamma.toFixed(2))))
    this.scanWhiteClip = Math.max(0, Math.min(70, Math.round(whiteClip)))
    this.persistPdfConfig()
  }

  async applyFitWidth() {
    await this.applyFit()
  }

  setScale(scale: number) {
    // Cancel any in-flight async applyFit so it never overwrites manual zoom
    this._fitGen++
    this.fitMode = 'custom'
    this.scale = Math.max(0.25, Math.min(Number(scale.toFixed(3)), 5))
    this.persistPdfConfig()
  }

  zoomBy(factor: number) {
    this.setScale(this.scale * factor)
  }

  zoomIn() {
    this.zoomBy(1.15)
  }

  zoomOut() {
    this.zoomBy(1 / 1.15)
  }

  setFitMode(mode: 'page' | 'width') {
    this.fitMode = mode
    this.persistPdfConfig()
    void this.applyFit()
  }

  setFitWidth(enabled: boolean) {
    this.setFitMode(enabled ? 'width' : 'page')
  }

  setSpread(spread: 'single' | 'double') {
    if (this.spread === spread) return
    this.spread = spread
    if (
      spread === 'double' &&
      this.currentPage > 1 &&
      this.currentPage % 2 === 0
    ) {
      this.currentPage = this.currentPage - 1
    }
    this.persistPdfConfig()
    if (this.fitMode !== 'custom') void this.applyFit()
  }

  setViewMode(mode: 'paged' | 'scroll') {
    if (this.viewMode === mode) return
    this.viewMode = mode
    if (mode === 'scroll' && this.fitMode === 'page') {
      this.fitMode = 'width'
    } else if (mode === 'paged' && this.fitMode === 'width') {
      this.fitMode = 'page'
    }
    this.persistPdfConfig()
    if (this.fitMode !== 'custom') void this.applyFit()
  }

  // ---- rendering ----

  async render(el: HTMLDivElement) {
    if (el === this._el) return
    this._el = ref(el)

    const file = await db?.files.get(this.book.id)
    if (!file) return

    const pdfjsLib = await loadPdfjs()

    const arrayBuffer = await file.file.arrayBuffer()
    this.pdf = ref(
      await pdfjsLib.getDocument(createPdfDocumentParams(arrayBuffer)).promise,
    )
    this.totalPages = this.pdf.numPages
    if (
      this.pendingInitialPage &&
      this.pendingInitialPage >= 1 &&
      this.totalPages > 0
    ) {
      this.currentPage = Math.min(this.pendingInitialPage, this.totalPages)
      this.pendingInitialPage = undefined
    } else if (this.book.percentage && this.totalPages > 0) {
      this.currentPage = Math.max(
        1,
        Math.round(this.book.percentage * this.totalPages) + 1,
      )
    } else {
      this.currentPage = 1
    }

    this.sections = ref(
      Array.from({ length: this.totalPages }, (_, i) => {
        return {
          href: `page:${i + 1}`,
          index: i + 1,
          length: 0,
          images: [],
        } as unknown as ISection
      }),
    )

    if (this.location) {
      this.timeline.unshift({
        location: this.location,
        timestamp: Date.now(),
      })
    }

    this.rendered = true
    void this.loadOutline()
  }

  private async loadOutline() {
    if (!this.pdf) return
    try {
      const outline = await this.pdf.getOutline()
      if (!outline?.length) return
      const toc = await this.buildOutline(outline)
      this.nav = {
        toc,
        tocById: {},
        tocByHref: {},
        landmarks: [],
      } as unknown as Navigation
      this.sections?.forEach((s, i) => {
        s.navitem = this.navItemForPage(i + 1)
      })
      // Labels may now come from the outline; drop any cached text model.
      getPdfTextCache(this).sections = undefined
    } catch {
      // outline is optional; ignore malformed PDFs
    }
  }

  private async buildOutline(
    nodes: any[],
    parent?: string,
  ): Promise<INavItem[]> {
    const items: INavItem[] = []
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      const page = await this.resolveDestPage(node.dest)
      const id = `${parent ?? 'root'}/${i}`
      const item: INavItem = {
        id,
        href: page ? `page:${page}` : '',
        label: node.title ?? '',
        parent,
      }
      if (node.items?.length) {
        item.subitems = await this.buildOutline(node.items, id)
      }
      items.push(item)
    }
    return items
  }

  public async resolveDestPage(dest: any): Promise<number | undefined> {
    try {
      if (!dest) return undefined
      const arr =
        typeof dest === 'string' ? await this.pdf.getDestination(dest) : dest
      if (!Array.isArray(arr) || arr.length === 0) return undefined
      const first = arr[0]
      if (typeof first === 'number') return first + 1
      if (first && typeof first === 'object' && 'num' in first) {
        const index = await this.pdf.getPageIndex(first)
        return index + 1
      }
    } catch {
      // ignore unresolvable destinations
    }
    return undefined
  }
}

export type DocumentTab = BookTab | PdfTab

type Tab = BookTab | PageTab | PdfTab
type TabParam = ConstructorParameters<
  typeof BookTab | typeof PageTab | typeof PdfTab
>[0]

export class Group {
  id = uuidv4()
  tabs: Tab[] = []

  constructor(
    tabs: Array<Tab | TabParam> = [],
    public selectedIndex = tabs.length - 1,
  ) {
    this.tabs = tabs.map((t) => {
      if (t instanceof BookTab || t instanceof PageTab || t instanceof PdfTab)
        return t
      const isPage = typeof t === 'function'
      return isPage
        ? new PageTab(t)
        : t.type === 'pdf'
        ? new PdfTab(t)
        : new BookTab(t)
    })
  }

  get selectedTab() {
    return this.tabs[this.selectedIndex]
  }

  get bookTabs() {
    return this.tabs.filter(
      (t) => t instanceof BookTab || t instanceof PdfTab,
    ) as (BookTab | PdfTab)[]
  }

  removeTab(index: number) {
    const tab = this.tabs.splice(index, 1)
    this.selectedIndex = updateIndex(this.tabs, index)
    return tab[0]
  }

  addTab(param: TabParam | Tab) {
    const isTab =
      param instanceof BookTab ||
      param instanceof PageTab ||
      param instanceof PdfTab
    const isPage = typeof param === 'function'

    const id = isTab ? param.id : isPage ? param.displayName : param.id

    const index = this.tabs.findIndex((t) => t.id === id)
    if (index > -1) {
      this.selectTab(index)
      return this.tabs[index]
    }

    const tab = isTab
      ? param
      : isPage
      ? new PageTab(param)
      : param.type === 'pdf'
      ? new PdfTab(param)
      : new BookTab(param)

    this.tabs.splice(++this.selectedIndex, 0, tab)
    return tab
  }

  replaceTab(param: TabParam, index = this.selectedIndex) {
    this.addTab(param)
    this.removeTab(index)
  }

  selectTab(index: number) {
    this.selectedIndex = index
  }
}

export class Reader {
  groups: Group[] = []
  focusedIndex = -1
  showingHome = true
  zenMode = false

  get focusedGroup() {
    return this.groups[this.focusedIndex]
  }

  get focusedTab() {
    return this.focusedGroup?.selectedTab
  }

  get focusedBookTab() {
    return this.focusedTab instanceof BookTab ? this.focusedTab : undefined
  }

  get focusedPdfTab() {
    return this.focusedTab instanceof PdfTab ? this.focusedTab : undefined
  }

  get focusedDocumentTab(): DocumentTab | undefined {
    const tab = this.focusedTab
    return tab instanceof BookTab || tab instanceof PdfTab ? tab : undefined
  }

  showHome() {
    this.showingHome = true
    this.zenMode = false
  }

  resumeReading() {
    if (this.groups.length > 0) {
      this.showingHome = false
      requestAnimationFrame(() => this.resize())
    }
  }

  setZenMode(enabled: boolean) {
    this.zenMode = enabled && !this.showingHome && this.groups.length > 0
    requestAnimationFrame(() => this.resize())
  }

  toggleZenMode() {
    this.setZenMode(!this.zenMode)
  }

  selectTab(groupIdx: number, tabIdx: number) {
    const group = this.groups[groupIdx]
    if (!group) return
    this.focusedIndex = groupIdx
    group.selectTab(tabIdx)
    this.showingHome = false
    requestAnimationFrame(() => this.resize())
  }

  addTab(param: TabParam | Tab, groupIdx = this.focusedIndex) {
    let group = this.groups[groupIdx]
    if (group) {
      this.focusedIndex = groupIdx
    } else {
      group = this.addGroup([])
    }
    this.showingHome = false
    return group.addTab(param)
  }

  removeTab(index: number, groupIdx = this.focusedIndex) {
    const group = this.groups[groupIdx]
    if (group?.tabs.length === 1) {
      this.removeGroup(groupIdx)
      return group.tabs[0]
    }
    return group?.removeTab(index)
  }

  replaceTab(
    param: TabParam,
    index = this.selectedIndexOrFocused(),
    groupIdx = this.focusedIndex,
  ) {
    const group = this.groups[groupIdx]
    group?.replaceTab(param, index)
  }

  private selectedIndexOrFocused() {
    return this.focusedGroup?.selectedIndex ?? 0
  }

  removeGroup(index: number) {
    this.groups.splice(index, 1)
    this.focusedIndex = updateIndex(this.groups, index)
    if (this.groups.length === 0) {
      this.showingHome = true
      this.zenMode = false
    }
  }

  addGroup(tabs: Array<Tab | TabParam>, index = this.focusedIndex + 1) {
    const group = proxy(new Group(tabs))
    this.groups.splice(index, 0, group)
    this.focusedIndex = index
    this.showingHome = false
    return group
  }

  selectGroup(index: number) {
    this.focusedIndex = index
    this.showingHome = false
  }

  clear() {
    this.groups = []
    this.focusedIndex = -1
    this.showingHome = true
    this.zenMode = false
  }

  resize() {
    this.groups.forEach(({ bookTabs }) => {
      bookTabs.forEach((tab) => {
        if (tab instanceof BookTab) {
          try {
            tab.rendition?.resize()
          } catch (error) {
            console.error(error)
          }
        }
      })
    })
  }
}

export const reader = proxy(new Reader())

export function useReaderSnapshot() {
  return useSnapshot(reader)
}

declare global {
  interface Window {
    reader: Reader
  }
}

if (!IS_SERVER) {
  window.reader = reader
}
