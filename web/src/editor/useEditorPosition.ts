import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useLocation } from 'react-router';

import { holdPosition, interactionEvents } from '../reader/position';

import {
  captureFromPane,
  isReadingAnchor,
  paneTopForAnchor,
  rememberAnchor,
  recallAnchor,
  type ReadingAnchor,
} from './anchor';
import { captureCaret, captureFromSource, scrollAnchorToTop } from './cmAnchor';
import { createPaneSync } from './paneSync';
import type { LayoutMode } from './useLayoutMode';

export interface UseEditorPositionOptions {
  path: string;
  drafting: boolean;
  view: EditorView | undefined;
  liveView: () => EditorView | undefined;
  revRef: RefObject<string>;
  mode: LayoutMode;
  previewHtml: string;
  choose: (next: LayoutMode) => void;
}

export interface EditorPosition {
  previewRef: RefObject<HTMLDivElement | null>;
  rememberReadingPosition: () => ReadingAnchor | undefined;
  chooseMode: (next: LayoutMode) => void;
  keepSourcePlace: () => void;
}

export function useEditorPosition({
  path,
  drafting,
  view,
  liveView,
  revRef,
  mode,
  previewHtml,
  choose,
}: UseEditorPositionOptions): EditorPosition {
  const location = useLocation();
  const arrivedWith = useRef(location.state);
  const previewRef = useRef<HTMLDivElement>(null);
  const leaderRef = useRef<'source' | 'preview' | undefined>(undefined);
  const hereRef = useRef<ReadingAnchor | undefined>(undefined);
  const readerMoved = useRef(false);

  const [sourceAt, setSourceAt] = useState<ReadingAnchor | undefined>(undefined);
  const [previewAt, setPreviewAt] = useState<ReadingAnchor | undefined>(undefined);

  const placeAt = useCallback((anchor: ReadingAnchor, preview: boolean): void => {
    hereRef.current = anchor;
    readerMoved.current = false;
    setSourceAt(anchor);
    if (preview) {
      setPreviewAt(anchor);
    }
  }, []);

  useEffect(() => {
    readerMoved.current = false;
    if (drafting) {
      return;
    }
    const carried = arrivedWith.current;
    const anchor =
      isReadingAnchor(carried) && carried.path === path ? carried : recallAnchor('edit', path);
    if (anchor !== undefined) {
      placeAt(anchor, true);
    }
  }, [drafting, path, placeAt]);

  useEffect(() => {
    const source = liveView();
    if (source === undefined || sourceAt === undefined) {
      return;
    }
    return holdPosition(() => {
      if (!readerMoved.current) {
        scrollAnchorToTop(source, sourceAt);
      }
    }, source.dom);
  }, [view, sourceAt, liveView]);

  useEffect(() => {
    const targets = [view?.dom, previewRef.current].filter((el): el is HTMLElement => el != null);
    const moved = (): void => {
      readerMoved.current = true;
    };
    for (const node of targets) {
      for (const name of interactionEvents) {
        node.addEventListener(name, moved, { passive: true, capture: true });
      }
    }
    return () => {
      for (const node of targets) {
        for (const name of interactionEvents) {
          node.removeEventListener(name, moved, { capture: true });
        }
      }
    };
  }, [view, mode]);

  const panes = useMemo(createPaneSync, []);

  useEffect(() => {
    const pane = previewRef.current;
    if (pane === null || previewAt === undefined || readerMoved.current || previewHtml === '') {
      return;
    }
    return holdPosition(() => {
      const source = liveView();
      const top = mode === 'split' && source !== undefined
        ? panes.paneTop(source, pane)
        : paneTopForAnchor(pane, previewAt);
      if (top !== undefined) {
        pane.scrollTop = top;
      }
    }, pane);
  }, [previewAt, previewHtml, mode, liveView, panes]);

  const heldAnchor = useCallback((): ReadingAnchor | undefined => {
    const here = hereRef.current;
    return here?.path === path && !readerMoved.current ? { ...here, rev: revRef.current } : undefined;
  }, [path, revRef]);

  const captureReadingPosition = useCallback((): ReadingAnchor | undefined => {
    const source = liveView();
    const pane = previewRef.current;
    const held = heldAnchor();
    if (held !== undefined) {
      return held;
    }
    if (pane !== null && (source === undefined || leaderRef.current === 'preview')) {
      return captureFromPane(pane, path, revRef.current);
    }
    if (source !== undefined) {
      return captureFromSource(source, path, revRef.current);
    }
    return undefined;
  }, [heldAnchor, path, liveView, revRef]);

  const rememberReadingPosition = useCallback((): ReadingAnchor | undefined => {
    const anchor = captureReadingPosition();
    if (anchor !== undefined) {
      rememberAnchor('view', anchor);
    }
    return anchor;
  }, [captureReadingPosition]);

  const chooseMode = useCallback(
    (next: LayoutMode): void => {
      const anchor = next === mode ? undefined : captureReadingPosition();
      if (anchor !== undefined) {
        placeAt(anchor, true);
      }
      choose(next);
    },
    [captureReadingPosition, choose, mode, placeAt],
  );

  const keepSourcePlace = useCallback((): void => {
    const source = liveView();
    const anchor =
      source === undefined
        ? captureReadingPosition()
        : (captureCaret(source, path, revRef.current) ?? heldAnchor() ?? captureFromSource(source, path, revRef.current));
    if (anchor !== undefined) {
      placeAt(anchor, false);
    }
  }, [captureReadingPosition, heldAnchor, liveView, path, placeAt, revRef]);

  useEffect(() => {
    const pane = previewRef.current;
    if (view === undefined || mode !== 'split' || pane === null) {
      return;
    }
    const scroller = view.scrollDOM;
    const syncFromSource = (): void => {
      if (leaderRef.current === 'source') {
        pane.scrollTop = panes.paneTop(view, pane);
      }
    };
    const syncFromPreview = (): void => {
      if (leaderRef.current === 'preview') {
        scroller.scrollTop = panes.sourceTop(view, pane);
      }
    };
    const takeSource = (): void => {
      leaderRef.current = 'source';
    };
    const takePreview = (): void => {
      leaderRef.current = 'preview';
    };

    scroller.addEventListener('scroll', syncFromSource, { passive: true });
    pane.addEventListener('scroll', syncFromPreview, { passive: true });
    for (const name of interactionEvents) {
      scroller.addEventListener(name, takeSource, { passive: true, capture: true });
      pane.addEventListener(name, takePreview, { passive: true, capture: true });
    }
    return () => {
      scroller.removeEventListener('scroll', syncFromSource);
      pane.removeEventListener('scroll', syncFromPreview);
      for (const name of interactionEvents) {
        scroller.removeEventListener(name, takeSource, { capture: true });
        pane.removeEventListener(name, takePreview, { capture: true });
      }
    };
  }, [view, mode, panes, previewHtml]);

  return { previewRef, rememberReadingPosition, chooseMode, keepSourcePlace };
}
