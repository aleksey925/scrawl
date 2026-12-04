import { useEffect, useRef, useState, type DependencyList } from 'react';

import type { ScrawlApi } from './client';
import type { DirListing, PageResponse } from './types';
import { ApiError } from './errors';

export interface AsyncState<T> {
  data?: T;
  error?: unknown;
  loading: boolean;
  stale: boolean;
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return error instanceof Error ? error.message : 'something went wrong';
}

const responses = new Map<string, unknown>();

const maxResponses = 60;

const warmed = new Map<string, unknown>();

const maxWarmed = 30;

function keep(answers: Map<string, unknown>, cap: number, key: string, data: unknown): void {
  answers.delete(key);
  answers.set(key, data);
  if (answers.size > cap) {
    const oldest = answers.keys().next();
    if (!oldest.done) {
      answers.delete(oldest.value);
    }
  }
}

function remember(key: string, data: unknown): void {
  warmed.delete(key);
  keep(responses, maxResponses, key, data);
}

function heldAnswer<T>(key: string | undefined): T | undefined {
  return key === undefined ? undefined : ((responses.get(key) ?? warmed.get(key)) as T | undefined);
}

function heldIfEqual<T>(held: T | undefined, data: T): T {
  return held !== undefined && (held === data || JSON.stringify(held) === JSON.stringify(data)) ? held : data;
}

export const answerKeys = {
  page: (path: string): string => `page:${path}`,
  dir: (path: string): string => `dir:${path}`,
  nav: 'nav',
};

export function seedResponse(key: string, data: unknown): void {
  remember(key, data);
}

type DirSource = Pick<ScrawlApi, 'dir'>;

type PageSource = Pick<ScrawlApi, 'page'>;

interface Ahead {
  source: object;
  answer: Promise<unknown>;
  at: number;
}

const ahead = new Map<string, Ahead>();

const aheadKeepMs = 10_000;

let generation = 0;

export function askAhead(key: string, source: object, ask: () => Promise<unknown>): () => void {
  const now = performance.now();
  for (const [name, question] of ahead) {
    if (now - question.at > aheadKeepMs) {
      ahead.delete(name);
    }
  }
  if (ahead.get(key)?.source === source) {
    return () => undefined;
  }
  const answer = ask();
  answer.catch(() => undefined);
  const asked = { source, answer, at: now };
  ahead.set(key, asked);
  return () => {
    if (ahead.get(key) === asked) {
      ahead.delete(key);
    }
  };
}

export function takeAhead<T>(key: string, source: object, ask: () => Promise<T>): Promise<T> {
  const taken = ahead.get(key);
  if (taken?.source !== source) {
    return ask();
  }
  ahead.delete(key);
  if (performance.now() - taken.at > aheadKeepMs) {
    return ask();
  }
  return (taken.answer as Promise<T>).catch(() => ask());
}

export function prefetchDir(source: DirSource, path: string): () => void {
  return askAhead(answerKeys.dir(path), source, () => source.dir(path, { background: true }));
}

export function prefetchPage(source: PageSource, path: string): () => void {
  return askAhead(answerKeys.page(path), source, () => source.page(path, { background: true }));
}

export function dirOf(source: DirSource, path: string, signal: AbortSignal): Promise<DirListing> {
  return takeAhead(answerKeys.dir(path), source, () => source.dir(path, { signal }));
}

export function pageOf(source: PageSource, path: string, signal: AbortSignal): Promise<PageResponse> {
  return takeAhead(answerKeys.page(path), source, () => source.page(path, { signal }));
}

export function warmDir(source: DirSource, path: string): void {
  const key = answerKeys.dir(path);
  if (heldAnswer(key) !== undefined || ahead.has(key)) {
    return;
  }
  const asked = generation;
  source.dir(path, { background: true }).then(
    (data) => {
      if (asked === generation && heldAnswer(key) === undefined) {
        keep(warmed, maxWarmed, key, data);
      }
    },
    () => undefined,
  );
}

export function forgetResponses(): void {
  responses.clear();
  warmed.clear();
  ahead.clear();
  generation += 1;
}

interface Answer<T> {
  data?: T;
  dataKey?: string;
  error?: unknown;
  loading: boolean;
}

export function useApi<T>(
  run: (signal: AbortSignal) => Promise<T>,
  deps: DependencyList,
  key?: string,
  { keepEqual = false }: { keepEqual?: boolean } = {},
): AsyncState<T> {
  const [state, setState] = useState<Answer<T>>(() => {
    const cached = heldAnswer<T>(key);
    return { data: cached, dataKey: cached === undefined ? undefined : key, loading: true };
  });
  const shown = useRef(state.data);
  shown.current = state.data;

  useEffect(() => {
    const controller = new AbortController();
    const cached = heldAnswer<T>(key);
    setState((prev) =>
      cached === undefined ? { ...prev, error: undefined, loading: true } : { data: cached, dataKey: key, loading: true },
    );
    run(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) {
          return;
        }
        const kept = keepEqual ? heldIfEqual(shown.current, data) : data;
        if (key !== undefined) {
          remember(key, kept);
        }
        setState({ data: kept, dataKey: key, loading: false });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ error, loading: false });
        }
      },
    );
    return () => controller.abort();
  }, deps);

  const { dataKey, ...rest } = state;
  return { ...rest, stale: key !== undefined && state.data !== undefined && dataKey !== key };
}
