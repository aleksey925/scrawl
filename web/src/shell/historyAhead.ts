import { api } from '../api/client';
import type { HistoryResponse, HistoryVersionResponse } from '../api/types';
import { askAhead, takeAhead } from '../api/useApi';
import { historyPage } from '../pagePreloads';
import { loadQuietly } from '../staleBundle';

const listKey = (path: string): string => `history:${path}`;

const versionKey = (path: string, rev: string): string => `history:${path}@${rev}`;

export function askHistoryAhead(path: string): void {
  loadQuietly(historyPage);
  askAhead(listKey(path), api, async () => {
    const answer = await api.history(path, { background: true });
    const first = answer.entries[0];
    if (first !== undefined) {
      askAhead(versionKey(first.path, first.rev), api, () =>
        api.historyVersion(first.path, first.rev, { background: true }),
      );
    }
    return answer;
  });
}

export function historyOf(path: string, signal: AbortSignal): Promise<HistoryResponse> {
  return takeAhead(listKey(path), api, () => api.history(path, { signal }));
}

export function versionOf(path: string, rev: string, signal: AbortSignal): Promise<HistoryVersionResponse> {
  return takeAhead(versionKey(path, rev), api, () => api.historyVersion(path, rev, { signal }));
}
