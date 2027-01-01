import { useBoolean } from '@literal-ui/hooks'
import React, { Fragment, useMemo, useState } from 'react'
import { MdCheck, MdDescription, MdSchool } from 'react-icons/md'
import { VscCopy } from 'react-icons/vsc'

import { Annotation } from '@flow/reader/annotation'
import { useTranslation } from '@flow/reader/hooks'
import { reader, useReaderSnapshot } from '@flow/reader/models'
import { copy, group, keys } from '@flow/reader/utils'
import {
  buildAnkiTsv,
  buildObsidianMarkdown,
  downloadTextFile,
  sanitizeFileName,
} from '@flow/reader/utils/exportNotes'

import { Row } from '../Row'
import { PaneViewProps, PaneView, Pane } from '../base'

export const AnnotationView: React.FC<PaneViewProps> = (props) => {
  return (
    <PaneView {...props}>
      <DefinitionPane />
      <AnnotationPane />
    </PaneView>
  )
}

const DefinitionPane: React.FC = () => {
  const { focusedDocumentTab } = useReaderSnapshot()
  const t = useTranslation('annotation')

  return (
    <Pane headline={t('definitions')} preferredSize={120}>
      {focusedDocumentTab?.book.definitions.map((d) => {
        return (
          <Row
            key={d}
            onDelete={() => {
              reader.focusedDocumentTab?.undefine(d)
            }}
          >
            {d}
          </Row>
        )
      })}
    </Pane>
  )
}

const AnnotationPane: React.FC = () => {
  const { focusedDocumentTab } = useReaderSnapshot()
  const t = useTranslation('annotation')
  const [feedback, setFeedback] = useState<'copy' | 'obsidian' | 'anki' | null>(
    null,
  )

  const annotations = useMemo(
    () => (focusedDocumentTab?.book.annotations as Annotation[]) ?? [],
    [focusedDocumentTab?.book.annotations],
  )
  const definitions = useMemo(
    () => (focusedDocumentTab?.book.definitions as string[]) ?? [],
    [focusedDocumentTab?.book.definitions],
  )

  const groupedAnnotation = useMemo(() => {
    return group(annotations ?? [], (a) => a.spine.index)
  }, [annotations])

  const bookTitle =
    focusedDocumentTab?.book.name ||
    focusedDocumentTab?.book.metadata?.title ||
    'Untitled'
  const author = focusedDocumentTab?.book.metadata?.creator

  const flashFeedback = (kind: 'copy' | 'obsidian' | 'anki') => {
    setFeedback(kind)
    window.setTimeout(
      () => setFeedback((prev) => (prev === kind ? null : prev)),
      1600,
    )
  }

  const handleCopyMarkdown = () => {
    const md = buildObsidianMarkdown({
      bookTitle,
      author,
      annotations,
      definitions,
    })
    copy(md)
    flashFeedback('copy')
  }

  const handleDownloadObsidian = () => {
    const md = buildObsidianMarkdown({
      bookTitle,
      author,
      annotations,
      definitions,
    })
    downloadTextFile(
      `${sanitizeFileName(bookTitle)}-notes.md`,
      md,
      'text/markdown;charset=utf-8',
    )
    flashFeedback('obsidian')
  }

  const handleDownloadAnki = () => {
    const tsv = buildAnkiTsv({
      bookTitle,
      author,
      annotations,
    })
    downloadTextFile(
      `${sanitizeFileName(bookTitle)}-anki.tsv`,
      tsv,
      'text/tab-separated-values;charset=utf-8',
    )
    flashFeedback('anki')
  }

  const hasExportable = annotations.length > 0 || definitions.length > 0

  return (
    <Pane
      headline={t('annotations')}
      actions={
        hasExportable
          ? [
              {
                id: 'copy-all',
                title: t('copy_as_markdown'),
                Icon: VscCopy,
                handle: handleCopyMarkdown,
              },
              {
                id: 'export-obsidian',
                title: t('export_obsidian'),
                Icon: MdDescription,
                handle: handleDownloadObsidian,
              },
              ...(annotations.length > 0
                ? [
                    {
                      id: 'export-anki',
                      title: t('export_anki'),
                      Icon: MdSchool,
                      handle: handleDownloadAnki,
                    },
                  ]
                : []),
            ]
          : undefined
      }
    >
      {hasExportable && (
        <div className="border-outline-variant/40 mx-2 mb-2 flex flex-wrap items-center gap-1 border-b pb-2 pt-1">
          <button
            type="button"
            onClick={handleCopyMarkdown}
            title={t('copy_as_markdown')}
            className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface-variant hover:text-on-surface inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
          >
            {feedback === 'copy' ? (
              <MdCheck size={12} className="text-emerald-600" />
            ) : (
              <VscCopy size={12} />
            )}
            <span>
              {feedback === 'copy' ? t('exported') : t('copy_markdown_short')}
            </span>
          </button>
          <button
            type="button"
            onClick={handleDownloadObsidian}
            title={t('export_obsidian')}
            className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface-variant hover:text-on-surface inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
          >
            {feedback === 'obsidian' ? (
              <MdCheck size={12} className="text-emerald-600" />
            ) : (
              <MdDescription size={12} className="text-primary" />
            )}
            <span>Obsidian .md</span>
          </button>
          {annotations.length > 0 && (
            <button
              type="button"
              onClick={handleDownloadAnki}
              title={t('export_anki')}
              className="bg-surface1 border-outline-variant/60 hover:border-primary/60 text-on-surface-variant hover:text-on-surface inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors"
            >
              {feedback === 'anki' ? (
                <MdCheck size={12} className="text-emerald-600" />
              ) : (
                <MdSchool size={12} className="text-primary" />
              )}
              <span>Anki .tsv</span>
            </button>
          )}
        </div>
      )}
      {keys(groupedAnnotation).map((k) => (
        <AnnotationBlock key={k} annotations={groupedAnnotation[k]!} />
      ))}
    </Pane>
  )
}

interface AnnotationBlockProps {
  annotations: Annotation[]
}
const AnnotationBlock: React.FC<AnnotationBlockProps> = ({ annotations }) => {
  const [expanded, toggle] = useBoolean(true)

  return (
    <div>
      <Row
        depth={1}
        badge
        expanded={expanded}
        toggle={toggle}
        subitems={annotations}
      >
        {annotations[0]?.spine.title}
      </Row>

      {expanded && (
        <div>
          {annotations.map((a) => (
            <Fragment key={a.id}>
              <Row
                depth={2}
                onClick={() => {
                  reader.focusedDocumentTab?.display(a.cfi)
                }}
                onDelete={() => {
                  reader.focusedDocumentTab?.removeAnnotation(a.cfi)
                }}
              >
                {a.text}
              </Row>
              {a.notes && (
                <Row
                  depth={3}
                  onClick={() => {
                    reader.focusedDocumentTab?.display(a.cfi)
                  }}
                >
                  <span className="text-outline">{a.notes}</span>
                </Row>
              )}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}

export default AnnotationView
