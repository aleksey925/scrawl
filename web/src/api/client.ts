import { mountBase } from '../mount';
import { encodeContentPath } from '../contentPath';
import {
  answeredByGateway, connectionFailed, connectionStalled, serverAnswered, signInTripDue, wroteSomething,
} from '../offline/connection';
import { answerUrl, dataCache, networkDeadlineMs } from '../offline/keys';
import { offlineWanted } from '../offline/preference';
import { togglesOf } from '../reader/findOptions';

import { ApiError } from './errors';
import type {
  ApiErrorBody,
  CompareRequest,
  CompareResponse,
  DeleteResponse,
  DirListing,
  Divergence,
  EntryKind,
  EntryPathResponse,
  ExportFormat,
  FileResponse,
  HistoryResponse,
  HistoryVersionResponse,
  MeResponse,
  MutationState,
  NavResponse,
  PageResponse,
  PreviewRequest,
  PreviewResponse,
  ResetRequest,
  ResetResponse,
  RunTicket,
  SaveFileRequest,
  SaveFileResponse,
  SearchResponse,
  SearchSettings,
  SpaceEntry,
  TreeResponse,
  UploadResponse,
  VersionSide,
  VersionWriteRequest,
  VersionWriteResponse,
} from './types';

export type UnauthorizedHandler = () => void;

export type UnauthorizedScope = 'shell' | 'screen';

const unauthorizedHandlers = new Map<UnauthorizedScope, UnauthorizedHandler>();

export function installUnauthorizedHandler(
  scope: UnauthorizedScope,
  handler: UnauthorizedHandler,
): () => void {
  unauthorizedHandlers.set(scope, handler);
  return () => {
    if (unauthorizedHandlers.get(scope) === handler) {
      unauthorizedHandlers.delete(scope);
    }
  };
}

function notifyUnauthorized(byGateway: boolean): void {
  const screen = unauthorizedHandlers.get('screen');
  const shell = unauthorizedHandlers.get('shell');
  if (screen !== undefined) {
    screen();
  } else if (shell !== undefined && (!byGateway || signInTripDue())) {
    shell();
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  background?: boolean;
}

interface CallOptions extends RequestOptions {
  body?: unknown;
  form?: FormData;
  allowStatus?: readonly number[];
  stored?: string;
  gatewaySignIn?: boolean;
}

export const backgroundHeader = 'X-Scrawl-Background';

const readingPost = /\/api\/(preview|compare|sync\/check|login|logout|run\/.+)$/;

function spaceUrl(path: string): string {
  return mountBase() + path;
}

function globalUrl(path: string): string {
  return path;
}

type QueryValue = string | number | undefined;

function withQuery(url: string, query: Record<string, QueryValue>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.set(name, String(value));
    }
  }
  const search = params.toString();
  return search === '' ? url : `${url}?${search}`;
}

function searchParams(settings: SearchSettings): Record<string, string | undefined> {
  const titles = settings.titles ? '1' : undefined;
  if (settings.fuzzy) {
    return { mode: 'fuzzy', titles };
  }
  return {
    case: settings.matchCase ? '1' : undefined,
    word: settings.word ? '1' : undefined,
    regex: settings.regex ? '1' : undefined,
    titles,
  };
}

export function settingsOfSearch(params: URLSearchParams): SearchSettings {
  return {
    fuzzy: params.get('mode') === 'fuzzy',
    ...togglesOf(params),
    titles: params.get('titles') === '1',
  };
}

export function searchTextOf(text: string, settings: SearchSettings): string {
  return settings.fuzzy ? text.trim() : text;
}

async function errorBody(response: Response): Promise<ApiErrorBody> {
  const fallback = `request failed with status ${response.status}`;
  try {
    const body = (await response.json()) as Partial<ApiErrorBody>;
    return { ...body, error: body.error !== undefined && body.error !== '' ? body.error : fallback };
  } catch {
    return { error: fallback };
  }
}

function watchStall(stored: string | undefined): () => void {
  if (stored === undefined || !offlineWanted()) {
    return () => undefined;
  }
  let waiting = true;
  const timer = window.setTimeout(() => {
    caches.match(stored, { cacheName: dataCache }).then(
      (kept) => {
        if (waiting && kept !== undefined) {
          connectionStalled();
        }
      },
      () => undefined,
    );
  }, networkDeadlineMs);
  return () => {
    waiting = false;
    window.clearTimeout(timer);
  };
}

async function send(method: string, url: string, options: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.background === true) {
    headers[backgroundHeader] = '1';
  }
  let body: BodyInit | undefined;
  if (options.form !== undefined) {
    body = options.form;
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const answered = watchStall(options.stored);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      credentials: 'same-origin',
      redirect: options.gatewaySignIn === true ? 'manual' : 'follow',
      signal: options.signal ?? null,
    });
  } catch (error) {
    if (error instanceof TypeError) {
      connectionFailed();
    }
    throw error;
  } finally {
    answered();
  }
  serverAnswered(response);
  if (method !== 'GET' && response.ok && !readingPost.test(url)) {
    wroteSomething();
  }

  const byGateway = options.gatewaySignIn === true && answeredByGateway(response);
  if ((response.status === 401 || byGateway) && options.background !== true) {
    notifyUnauthorized(byGateway);
  }
  const allowed = options.allowStatus?.includes(response.status) ?? false;
  if (!response.ok && !allowed) {
    throw new ApiError(response.status, await errorBody(response));
  }
  return response;
}

async function call<T>(method: string, url: string, options: CallOptions = {}): Promise<T> {
  const response = await send(method, url, options);
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

function isPage(body: PageResponse | ApiErrorBody): body is PageResponse {
  return body.kind === 'document' || body.kind === 'missing-document' || body.kind === 'file';
}

function fileUrl(path: string): string {
  return spaceUrl(`/api/file/${encodeContentPath(path)}`);
}

function historyUrl(path: string): string {
  return spaceUrl(`/api/history/${encodeContentPath(path)}`);
}

export function versionFileUrl(path: string, rev: string, side: VersionSide): string {
  return withQuery(historyUrl(path), { rev, raw: side });
}

export type VersionWriteOutcome = { ok: true; state: MutationState } | { ok: false; current: string };

async function writeVersion(
  action: 'restore' | 'undo',
  path: string,
  body: VersionWriteRequest,
  options?: RequestOptions,
): Promise<VersionWriteOutcome> {
  const res = await call<VersionWriteResponse | ApiErrorBody>(
    'POST',
    spaceUrl(`/api/history/${action}/${encodeContentPath(path)}`),
    { ...options, body, allowStatus: [412] },
  );
  return 'current_content' in res && res.current_content !== undefined
    ? { ok: false, current: res.current_content }
    : { ok: true, state: res as MutationState };
}

export interface ScrawlApi {
  page(path: string, options?: RequestOptions): Promise<PageResponse>;
  dir(path: string, options?: RequestOptions): Promise<DirListing>;
  nav(options?: RequestOptions): Promise<NavResponse>;
  me(options?: RequestOptions): Promise<MeResponse>;
  spaces(options?: RequestOptions): Promise<SpaceEntry[]>;
  tree(options?: RequestOptions): Promise<TreeResponse>;
  file(path: string, options?: RequestOptions): Promise<FileResponse>;
  saveFile(path: string, body: SaveFileRequest, options?: RequestOptions): Promise<SaveFileResponse>;
  createEntry(path: string, kind: EntryKind, options?: RequestOptions): Promise<EntryPathResponse>;
  deleteEntry(path: string, options?: RequestOptions): Promise<DeleteResponse>;
  restoreTrashed(id: string, options?: RequestOptions): Promise<EntryPathResponse>;
  move(from: string, to: string, options?: RequestOptions): Promise<EntryPathResponse>;
  find(query: string, settings: SearchSettings, limit?: number, options?: RequestOptions): Promise<SearchResponse>;
  history(path: string, options?: RequestOptions): Promise<HistoryResponse>;
  historyVersion(path: string, rev: string, options?: RequestOptions): Promise<HistoryVersionResponse>;
  restoreVersion(path: string, body: VersionWriteRequest, options?: RequestOptions): Promise<VersionWriteOutcome>;
  undoChange(path: string, body: VersionWriteRequest, options?: RequestOptions): Promise<VersionWriteOutcome>;
  preview(body: PreviewRequest, options?: RequestOptions): Promise<PreviewResponse>;
  compare(body: CompareRequest, options?: RequestOptions): Promise<CompareResponse>;
  upload(dir: string, file: File, doc?: string, options?: RequestOptions): Promise<UploadResponse>;
  syncCheck(options?: RequestOptions): Promise<Divergence>;
  syncReset(body: ResetRequest, options?: RequestOptions): Promise<ResetResponse>;
  exportNote(path: string, format: ExportFormat, options?: RequestOptions): Promise<Blob>;
  runTicket(path: string, offline: boolean, options?: RequestOptions): Promise<RunTicket>;
  logout(options?: RequestOptions): Promise<void>;
}

export const api: ScrawlApi = {
  page: async (path, options) => {
    const url = answerUrl.page(mountBase(), path);
    const body = await call<PageResponse | ApiErrorBody>('GET', url, { ...options, allowStatus: [404], stored: url });
    if (!isPage(body)) {
      throw new ApiError(404, body);
    }
    return body;
  },

  dir: (path, options) => {
    const url = answerUrl.dir(mountBase(), path);
    return call<DirListing>('GET', url, { ...options, stored: url });
  },

  nav: (options) =>
    call<NavResponse>('GET', spaceUrl('/api/nav'), {
      ...options,
      stored: answerUrl.nav(mountBase()),
    }),

  me: (options) => call<MeResponse>('GET', spaceUrl('/api/me'), { ...options, gatewaySignIn: true }),

  spaces: (options) => call<SpaceEntry[]>('GET', globalUrl('/api/spaces'), options),

  tree: (options) => call<TreeResponse>('GET', spaceUrl('/api/tree'), options),

  file: (path, options) => call<FileResponse>('GET', fileUrl(path), options),

  saveFile: (path, body, options) => call<SaveFileResponse>('PUT', fileUrl(path), { ...options, body }),

  createEntry: (path, kind, options) =>
    call<EntryPathResponse>('POST', fileUrl(path), { ...options, body: { type: kind } }),

  deleteEntry: (path, options) =>
    call<DeleteResponse>(
      'DELETE',
      withQuery(fileUrl(path), { recursive: 'true' }),
      options,
    ),

  restoreTrashed: (id, options) =>
    call<EntryPathResponse>('POST', spaceUrl('/api/trash/restore'), { ...options, body: { id } }),

  move: (from, to, options) =>
    call<EntryPathResponse>('POST', spaceUrl('/api/move'), { ...options, body: { from, to } }),

  find: (query, settings, limit, options) =>
    call<SearchResponse>('GET', withQuery(spaceUrl('/api/search'), { q: query, limit, ...searchParams(settings) }), options),

  history: (path, options) => call<HistoryResponse>('GET', historyUrl(path), options),

  historyVersion: (path, rev, options) =>
    call<HistoryVersionResponse>('GET', withQuery(historyUrl(path), { rev }), options),

  restoreVersion: (path, body, options) => writeVersion('restore', path, body, options),

  undoChange: (path, body, options) => writeVersion('undo', path, body, options),

  preview: (body, options) =>
    call<PreviewResponse>('POST', spaceUrl('/api/preview'), { ...options, body }),

  compare: (body, options) =>
    call<CompareResponse>('POST', spaceUrl('/api/compare'), { ...options, body }),

  upload: (dir, file, doc, options) => {
    const form = new FormData();
    form.set('file', file);
    const url = withQuery(spaceUrl(`/api/upload/${encodeContentPath(dir)}`), { doc });
    return call<UploadResponse>('POST', url, { ...options, form });
  },

  syncCheck: (options) => call<Divergence>('POST', spaceUrl('/api/sync/check'), options),

  syncReset: (body, options) =>
    call<ResetResponse>('POST', spaceUrl('/api/sync/reset'), { ...options, body }),

  exportNote: async (path, format, options) => {
    const url = withQuery(spaceUrl(`/api/export/${encodeContentPath(path)}`), { format });
    return (await send('GET', url, options)).blob();
  },

  runTicket: (path, offline, options) =>
    call<RunTicket>('POST', spaceUrl(`/api/run/${encodeContentPath(path)}`), { ...options, body: { offline } }),

  logout: (options) => call<void>('POST', globalUrl('/api/logout'), options),
};
