// https://github.com/juliankrispel/use-text-selection

import { useEventListener } from '@literal-ui/hooks'
import { useCallback, useEffect, useState } from 'react'

import { isTouchScreen } from '../platform'

import { useForceRender } from './useForceRender'

export function hasSelection(
  selection?: Selection | null,
): selection is Selection {
  return !(!selection || selection.isCollapsed)
}

// https://htmldom.dev/get-the-direction-of-the-text-selection/
export function isForwardSelection(selection: Selection) {
  if (selection.anchorNode && selection.focusNode) {
    const range = document.createRange()
    range.setStart(selection.anchorNode, selection.anchorOffset)
    range.setEnd(selection.focusNode, selection.focusOffset)

    return !range.collapsed
  }

  return true
}

export function useTextSelection(win?: Window) {
  const [selection, setSelection] = useState<Selection | undefined>()
  const render = useForceRender()

  // Clear stale selection references when the chapter iframe changes
  useEffect(() => {
    setSelection(undefined)
  }, [win])

  const syncSelection = useCallback(() => {
    if (!win) return
    const s = win.getSelection()
    if (hasSelection(s)) {
      // `getSelection` returns the same Selection instance across updates,
      // so force a re-render to pick up the updated Range / ClientRects.
      render()
      setSelection(s)
    } else {
      setSelection(undefined)
    }
  }, [win, render])

  // Touch devices rely on `selectionchange`; desktop updates on `mouseup`
  useEventListener(
    isTouchScreen ? win?.document : win,
    isTouchScreen ? 'selectionchange' : 'mouseup',
    syncSelection,
  )

  // Also catch drags that start inside the ePub iframe and release outside it
  // (e.g., over margins, footer, or adjacent panels).
  useEffect(() => {
    if (
      isTouchScreen ||
      !win ||
      typeof window === 'undefined' ||
      win === window
    )
      return
    const onParentMouseUp = () => {
      const s = win.getSelection()
      if (hasSelection(s)) {
        render()
        setSelection(s)
      }
    }
    window.addEventListener('mouseup', onParentMouseUp)
    return () => window.removeEventListener('mouseup', onParentMouseUp)
  }, [win, render])

  // Support keyboard-driven selection inside the iframe (Shift+Arrow / Ctrl+A)
  useEventListener(win, 'keyup', (e) => {
    if (isTouchScreen) return
    // Do not disturb active selection menu on plain Ctrl+C / Cmd+C copy
    if (
      (e.ctrlKey || e.metaKey) &&
      (e.code === 'KeyC' || e.key.toLowerCase() === 'c')
    ) {
      return
    }
    if (
      e.shiftKey ||
      ((e.ctrlKey || e.metaKey) &&
        (e.code === 'KeyA' || e.key.toLowerCase() === 'a'))
    ) {
      syncSelection()
    }
  })

  // Keep desktop state clean when the selection is collapsed externally
  useEventListener(win?.document, 'selectionchange', () => {
    if (isTouchScreen || !win) return
    const s = win.getSelection()
    if (!hasSelection(s)) {
      setSelection((prev) => (prev ? undefined : prev))
    }
  })

  // https://stackoverflow.com/questions/3413683/disabling-the-context-menu-on-long-taps-on-android
  useEventListener(win, 'contextmenu', (e) => {
    if (isTouchScreen) {
      e.preventDefault()
    }
  })

  return [selection, setSelection] as const
}
