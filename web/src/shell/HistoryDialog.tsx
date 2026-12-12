import {
  ActionIcon,
  Button,
  Center,
  CloseButton,
  Loader,
  MANTINE_TRANSITIONS,
  Modal,
  Stack,
  Text,
  type MantineTransition,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { useEffect, useLayoutEffect, useRef, useState, type JSX, type ReactNode } from 'react';

import { api, versionFileUrl } from '../api/client';
import type { HistoryEntry, HistoryVersionResponse } from '../api/types';
import { errorText, useApi, type AsyncState } from '../api/useApi';
import { AsyncContent } from '../components/AsyncContent';
import { Btn } from '../components/Btn';
import { DialogActions, dialogActionsProps } from '../components/DialogActions';
import { absoluteTime, versionTime } from '../components/formats';
import { Hint } from '../components/Hint';
import { Segmented, type SegmentedOption } from '../components/Segmented';
import { Sheet } from '../components/Sheet';
import { RenderedDiff, type DiffLayout } from '../diff/RenderedDiff';
import { IconDownload, IconHistory, IconMaximize, IconMinimize, IconUndo } from '../icons';
import { isMarkdown } from '../paths';
import { scrollParent } from '../reader/scroll';
import { localStore, readText, writeText } from '../storage';
import { layout, layoutBreakpoints, useBelow } from '../theme';
import { blockColorOf, blockStyle } from '../themes';
import { showToast } from '../toast';

import { DiffView } from './DiffView';
import { historyOf, versionOf } from './historyAhead';
import classes from './HistoryDialog.module.css';
import { basenameOf } from './naming';
import { useAccount } from './NavContext';
import { useMutationState } from './useMutationState';
import { VersionFile } from './VersionFile';

function whoOf(actor: string): string {
  if (actor === '') {
    return 'unknown';
  }
  if (actor === 'external') {
    return 'outside the app';
  }
  return actor.replace(/^token:/, '');
}

function tagOf(entry: HistoryEntry): string {
  if (entry.actor.startsWith('token:')) {
    return 'API';
  }
  if (entry.actor === 'external') {
    return 'On disk';
  }
  switch (entry.kind) {
    case 'added':
      return 'Create';
    case 'renamed':
      return 'Rename';
    case 'deleted':
      return 'Delete';
    default:
      return 'Edit';
  }
}

function sameAsNow(entry: HistoryEntry): boolean {
  return !entry.restorable && entry.blob !== '';
}

type Noun = 'note' | 'file';

const deletionReason = 'This version was a deletion';

function restoreReason(entry: HistoryEntry): string | undefined {
  return !entry.restorable && entry.blob === '' ? deletionReason : undefined;
}

function undoReason(entry: HistoryEntry, rev: string | undefined, noun: Noun): string | undefined {
  if (rev === '') {
    return `The ${noun} is deleted now`;
  }
  if (entry.undoable) {
    return undefined;
  }
  if (entry.blob === '') {
    return deletionReason;
  }
  return entry.kind === 'added' ? `This version created the ${noun}` : 'This version changed no text';
}

interface VersionChoicesProps {
  noun: Noun;
  text: boolean;
  undoBlockedBy: string | undefined;
  restore: boolean;
  restoreBlockedBy: string | undefined;
  busy: boolean;
  writable: boolean;
  download: VersionDownload | undefined;
  onUndo: () => void;
  onRestore: () => void;
}

interface VersionDownload {
  href: string;
  name: string;
}

function versionDownload(state: AsyncState<HistoryVersionResponse | undefined>, rev: string): VersionDownload | undefined {
  const data = state.data;
  if (data?.rev !== rev || (data.type !== 'image' && data.type !== 'other') || data.after_size === undefined) {
    return undefined;
  }
  if (data.max_size !== undefined && data.after_size > data.max_size) {
    return undefined;
  }
  return { href: versionFileUrl(data.path, rev, 'after'), name: basenameOf(data.path) };
}

function blockedReasons(text: boolean, undoBlockedBy: string | undefined, restoreBlockedBy: string | undefined): string[] {
  return [...new Set([text ? undoBlockedBy : undefined, restoreBlockedBy])].filter((reason) => reason !== undefined);
}

function VersionChoices({
  noun,
  text,
  undoBlockedBy,
  restore,
  restoreBlockedBy,
  busy,
  writable,
  download,
  onUndo,
  onRestore,
}: VersionChoicesProps): JSX.Element {
  const undo = writable && text && undoBlockedBy === undefined;
  const restoreShown = writable && restore;
  const reasons = writable ? blockedReasons(text, undoBlockedBy, restoreBlockedBy) : [];
  return (
    <div className={classes.actions}>
      {(undo || restoreShown || download !== undefined) && (
        <div className={classes.choices}>
          {undo && (
            <Btn variant="primary" size="md" icon={IconUndo} testId="version-undo" hint="Keeps every later change" disabled={busy} fullWidth onClick={onUndo}>
              Undo only this change
            </Btn>
          )}
          {restoreShown && (
            <Btn
              variant={undo ? 'secondary' : 'primary'}
              size="md"
              icon={IconHistory}
              testId="version-restore"
              hint={`Returns the whole ${noun} to this version`}
              disabled={busy}
              fullWidth
              onClick={onRestore}
            >
              Restore this version
            </Btn>
          )}
          {download !== undefined && (
            <Btn variant="secondary" size="md" icon={IconDownload} testId="version-download" fullWidth href={download.href} download={download.name}>
              Download this version
            </Btn>
          )}
        </div>
      )}
      {reasons.length > 0 && (
        <p data-testid="history-actions-hint" className={classes.hint}>
          {reasons.map((reason) => (
            <span key={reason} className={classes.hintLine}>
              {reason}.
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

type VersionAction = 'restore' | 'undo';

interface VersionActionSpec {
  write: typeof api.restoreVersion;
  title: string;
  effect: (at: string, noun: Noun) => string;
  confirm: string;
  done: string;
  failed: string;
}

const versionActions: Record<VersionAction, VersionActionSpec> = {
  restore: {
    write: api.restoreVersion,
    title: 'Restore this version?',
    effect: (at, noun) => `The ${noun} is overwritten with the version from ${at}.`,
    confirm: 'Restore',
    done: 'Restored',
    failed: 'Restore failed',
  },
  undo: {
    write: api.undoChange,
    title: 'Undo this change?',
    effect: (at, noun) => `The change from ${at} is taken out of the ${noun}, and the changes after it stay.`,
    confirm: 'Undo',
    done: 'Undone',
    failed: 'Undo failed',
  },
};

type DiffMode = 'rendered' | 'source';

const diffModes: readonly [DiffMode, ...DiffMode[]] = ['rendered', 'source'];

const diffModeOptions: SegmentedOption<DiffMode>[] = [
  { value: 'rendered', label: 'Rendered' },
  { value: 'source', label: 'Source' },
];

const diffLayouts: readonly [DiffLayout, ...DiffLayout[]] = ['split', 'unified'];

const diffLayoutOptions: SegmentedOption<DiffLayout>[] = [
  { value: 'split', label: 'Split' },
  { value: 'unified', label: 'Unified' },
];

const dialogSizes = ['normal', 'expanded'] as const;

const expandedGap = 16;

const dialogTransition: MantineTransition = {
  ...MANTINE_TRANSITIONS['fade-down'],
  transitionProperty: 'opacity, transform, flex-basis, height',
};

function useStoredChoice<T extends string>(key: string, values: readonly [T, ...T[]]): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const stored = readText(localStore(), key);
    return values.find((entry) => entry === stored) ?? values[0];
  });
  function choose(next: T): void {
    writeText(localStore(), key, next);
    setValue(next);
  }
  return [value, choose];
}

interface VersionDiffProps {
  state: AsyncState<HistoryVersionResponse | undefined>;
  rev: string;
  mode: DiffMode;
  layout: DiffLayout;
  noun: Noun;
}

function VersionDiff({ state, rev, mode, layout, noun }: VersionDiffProps): JSX.Element {
  if (state.error !== undefined) {
    return (
      <Text data-testid="history-detail-error" size="sm" c="red">
        {errorText(state.error)}
      </Text>
    );
  }
  if (state.data?.rev !== rev) {
    return (
      <Center data-testid="history-detail-loading" py="xl">
        <Loader size="sm" />
      </Center>
    );
  }
  const { changes, diff, type } = state.data;
  if (type === 'image' || type === 'other') {
    return (
      <VersionFile
        path={state.data.path}
        rev={rev}
        picture={type === 'image'}
        beforeSize={state.data.before_size}
        afterSize={state.data.after_size}
        maxSize={state.data.max_size}
      />
    );
  }
  if (changes !== undefined && mode === 'rendered') {
    return <RenderedDiff rows={changes} layout={layout} oldLabel="Before" newLabel="This version" version={rev} />;
  }
  if (diff === undefined || diff === '') {
    return (
      <Text data-testid="history-diff-empty" size="sm" c="dimmed">
        This version left no patch for the {noun}.
      </Text>
    );
  }
  return <DiffView patch={diff} />;
}

interface VersionFactsProps {
  entry: HistoryEntry;
  path: string;
  currentMark: string;
}

function VersionFacts({ entry, path, currentMark }: VersionFactsProps): JSX.Element {
  const who = whoOf(entry.actor);
  const color = blockColorOf(who);
  return (
    <>
      <span className={classes.line}>
        <span data-testid="version-when" className={classes.time} title={absoluteTime(entry.at)}>
          {versionTime(entry.at)}
          {sameAsNow(entry) && <span className={classes.current}>{currentMark}</span>}
        </span>
      </span>
      <span className={classes.line}>
        <span
          className={classes.avatar}
          style={blockStyle(color)}
          aria-hidden
        >
          {who.slice(0, 1).toUpperCase()}
        </span>
        <span data-testid="version-actor" className={classes.actor}>
          {who}
        </span>
        <span
          data-testid="version-kind"
          data-kind={entry.kind}
          className={classes.kind}
        >
          {tagOf(entry)}
        </span>
      </span>
      {entry.path !== path && (
        <span data-testid="version-moved" className={classes.moved}>
          as {entry.path}
        </span>
      )}
    </>
  );
}

interface VersionRowProps {
  entry: HistoryEntry;
  path: string;
  selected: boolean;
  onPick: () => void;
}

function versionAttributes(entry: HistoryEntry, selected: boolean): Record<string, string | undefined> {
  return {
    'data-testid': 'version',
    'data-rev': entry.rev,
    'data-selected': selected ? 'true' : 'false',
    'aria-current': selected ? 'true' : undefined,
  };
}

function VersionRow({ entry, path, selected, onPick }: VersionRowProps): JSX.Element {
  return (
    <button type="button" {...versionAttributes(entry, selected)} className={classes.row} onClick={onPick}>
      <VersionFacts entry={entry} path={path} currentMark=" current" />
    </button>
  );
}

interface VersionCardProps {
  entry: HistoryEntry;
  path: string;
  selected: boolean;
  onPick: (head: HTMLElement) => void;
  children: ReactNode;
}

function VersionCard({ entry, path, selected, onPick, children }: VersionCardProps): JSX.Element {
  return (
    <div data-selected={selected ? 'true' : 'false'} className={classes.card}>
      <button
        type="button"
        {...versionAttributes(entry, selected)}
        aria-expanded={selected}
        className={classes.cardHead}
        onClick={(event) => onPick(event.currentTarget)}
      >
        <VersionFacts entry={entry} path={path} currentMark=" · current" />
      </button>
      {selected && <div className={classes.cardBody}>{children}</div>}
    </div>
  );
}

function versionCount(count: number): string {
  return count === 1 ? '1 version' : `${count} versions`;
}

export interface HistoryDialogProps {
  path: string;
  onClose: () => void;
  onNoteChanged: () => void;
}

export function HistoryDialog({ path, onClose, onNoteChanged }: HistoryDialogProps): JSX.Element {
  const { canWrite } = useAccount();
  const reportMutation = useMutationState();
  const phone = useBelow(layoutBreakpoints.phone);
  const [mode, setMode] = useStoredChoice('scrawl.history.diff', diffModes);
  const [diffLayout, setDiffLayout] = useStoredChoice('scrawl.history.layout', diffLayouts);
  const [size, setSize] = useStoredChoice('scrawl.history.size', dialogSizes);
  const expanded = size === 'expanded' && !phone;
  const noun: Noun = isMarkdown(path) ? 'note' : 'file';

  const [token, setToken] = useState(0);
  const [selectedRev, setSelectedRev] = useState<string | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [conflict, setConflict] = useState<string | undefined>(undefined);
  const [opened, setOpened] = useState(true);
  const close = (): void => setOpened(false);

  const history = useApi((signal) => historyOf(path, signal), [path, token]);

  const entries = history.data?.entries ?? [];
  const selected = entries.find((row) => row.rev === selectedRev) ?? entries[0];

  const detail = useApi<HistoryVersionResponse | undefined>(
    (signal) =>
      selected === undefined ? Promise.resolve(undefined) : versionOf(selected.path, selected.rev, signal),
    [selected?.path, selected?.rev],
  );

  useEffect(() => {
    setSelectedRev((prev) => prev ?? history.data?.entries[0]?.rev);
  }, [history.data]);

  const pickedHead = useRef<{ head: HTMLElement; top: number } | undefined>(undefined);

  function pickCard(head: HTMLElement, version: string): void {
    if (version === selected?.rev) {
      return;
    }
    pickedHead.current = { head, top: head.getBoundingClientRect().top };
    setSelectedRev(version);
  }

  useLayoutEffect(() => {
    const picked = pickedHead.current;
    pickedHead.current = undefined;
    if (picked === undefined) {
      return;
    }
    const delta = picked.head.getBoundingClientRect().top - picked.top;
    if (delta !== 0) {
      scrollParent(picked.head)?.scrollBy({ top: delta, behavior: 'instant' });
    }
  }, [selected?.rev]);

  const rev = history.loading ? undefined : history.data?.rev;
  const text = history.data?.text ?? true;

  async function runWrite(action: VersionAction, entry: HistoryEntry, base: string): Promise<void> {
    if (writing) {
      return;
    }
    setWriting(true);
    const spec = versionActions[action];
    try {
      const outcome = await spec.write(path, { rev: base, version: entry.rev, from: entry.path });
      if (!outcome.ok) {
        setConflict(outcome.current);
        return;
      }
      reportMutation(outcome.state, spec.done);
      setToken((seen) => seen + 1);
      onNoteChanged();
    } catch (error) {
      showToast('error', { title: spec.failed, message: errorText(error) });
    } finally {
      setWriting(false);
    }
  }

  function askWrite(action: VersionAction, entry: HistoryEntry): void {
    if (rev === undefined) {
      return;
    }
    const spec = versionActions[action];
    modals.openConfirmModal({
      title: spec.title,
      children: (
        <Text data-testid="modal" data-variant="confirm" size="sm">
          {spec.effect(absoluteTime(entry.at), noun)} {text ? 'The text' : 'What'} it has now stays in history and can be
          restored back.
        </Text>
      ),
      labels: { confirm: spec.confirm, cancel: 'Cancel' },
      confirmProps: { 'data-testid': 'modal-confirm' },
      cancelProps: { 'data-testid': 'modal-cancel' },
      groupProps: dialogActionsProps,
      onConfirm: () => void runWrite(action, entry, rev),
    });
  }

  const restore = selected?.restorable ?? true;
  const restoreBlockedBy = selected === undefined ? undefined : restoreReason(selected);
  const undoBlockedBy = selected === undefined ? undefined : undoReason(selected, rev, noun);
  const busy = writing || rev === undefined || history.loading;
  const changes = detail.data?.changes !== undefined;
  const modeToggle = changes && (
    <Segmented
      data-testid="history-diff-view"
      className={classes.toggle}
      size={phone ? 'sm' : 'xs'}
      value={mode}
      onChange={setMode}
      aria-label="Show the change"
      options={diffModeOptions}
    />
  );
  const layoutToggle = changes && mode === 'rendered' && (
    <Segmented
      data-testid="history-diff-layout"
      className={classes.toggle}
      size={phone ? 'sm' : 'xs'}
      value={diffLayout}
      onChange={setDiffLayout}
      aria-label="Lay out the change"
      options={diffLayoutOptions}
    />
  );

  return (
    <>
      {phone ? (
        <Sheet
          opened={opened}
          onClose={close}
          onExitTransitionEnd={onClose}
          testId="history-dialog"
          tall
          title={
            <>
              <span data-testid="history-title">History</span>
              {history.data !== undefined && (
                <span data-testid="history-count" className={classes.sheetCount}>
                  {` · ${versionCount(history.data.entries.length)}`}
                </span>
              )}
            </>
          }
          subtitle={basenameOf(path)}
        >
          <div data-testid="history-list" className={classes.cards}>
            <AsyncContent state={history} testId="history">
              {(data) =>
                data.entries.length === 0 ? (
                  <div data-testid="history-empty" className={classes.sheetEmpty}>
                    Nothing was recorded for this {noun}.
                  </div>
                ) : (
                  data.entries.map((version) => (
                    <VersionCard
                      key={version.rev}
                      entry={version}
                      path={path}
                      selected={version.rev === selected?.rev}
                      onPick={(head) => pickCard(head, version.rev)}
                    >
                      {changes && (
                        <div className={classes.cardTools}>
                          {modeToggle}
                          {layoutToggle}
                        </div>
                      )}
                      <section data-testid="history-version" className={classes.cardDiff}>
                        <VersionDiff state={detail} rev={version.rev} mode={mode} layout={diffLayout} noun={noun} />
                      </section>
                      <VersionChoices
                        noun={noun}
                        text={text}
                        undoBlockedBy={undoBlockedBy}
                        restore={restore}
                        restoreBlockedBy={restoreBlockedBy}
                        busy={busy}
                        writable={canWrite}
                        download={versionDownload(detail, version.rev)}
                        onUndo={() => askWrite('undo', version)}
                        onRestore={() => askWrite('restore', version)}
                      />
                    </VersionCard>
                  ))
                )
              }
            </AsyncContent>
          </div>
        </Sheet>
      ) : (
        <Modal
          opened={opened}
          onClose={close}
          onExitTransitionEnd={onClose}
          size={expanded ? '100%' : 1100}
          xOffset={expanded ? expandedGap : undefined}
          yOffset={expanded ? expandedGap : undefined}
          transitionProps={{ transition: dialogTransition }}
          withCloseButton={false}
          padding={0}
          centered
          aria-label="History"
          classNames={{ content: classes.content, body: classes.body }}
          data-testid="history-dialog"
          data-expanded={expanded ? 'true' : 'false'}
        >
          <section data-testid="history-version" className={classes.version}>
            <div className={classes.bar}>
              {modeToggle}
              {layoutToggle}
              <span data-testid="history-when" className={classes.when}>
                {selected === undefined ? 'What changed' : `What changed in ${versionTime(selected.at)}`}
              </span>
            </div>
            <div className={classes.diff}>
              {selected !== undefined && <VersionDiff state={detail} rev={selected.rev} mode={mode} layout={diffLayout} noun={noun} />}
            </div>
          </section>

          <aside data-testid="history-list" className={classes.panel}>
            <div className={classes.head}>
              <h2 data-testid="history-title" className={classes.title}>
                Versions
              </h2>
              <span data-testid="history-count" className={classes.count}>
                {history.data?.entries.length}
              </span>
              <Hint label={expanded ? 'Shrink' : 'Expand'}>
                <ActionIcon
                  data-testid="history-expand"
                  variant="subtle"
                  color="gray"
                  aria-label={expanded ? 'Shrink the history' : 'Expand the history'}
                  aria-pressed={expanded}
                  onClick={() => setSize(expanded ? 'normal' : 'expanded')}
                >
                  {expanded ? <IconMinimize size={layout.iconSizeSmall} /> : <IconMaximize size={layout.iconSizeSmall} />}
                </ActionIcon>
              </Hint>
              <CloseButton data-testid="history-close" aria-label="Close the history" onClick={close} />
            </div>
            <div className={classes.list} tabIndex={-1} data-autofocus>
              <AsyncContent state={history} testId="history">
                {(data) =>
                  data.entries.length === 0 ? (
                    <div data-testid="history-empty" className={classes.empty}>
                      Nothing was recorded for this {noun}.
                    </div>
                  ) : (
                    data.entries.map((version) => {
                      const picked = version.rev === selected?.rev;
                      const download = picked ? versionDownload(detail, version.rev) : undefined;
                      const withActions = picked && (canWrite || download !== undefined);
                      return (
                        <div key={version.rev} className={withActions ? classes.rowGroup : undefined}>
                          <VersionRow entry={version} path={path} selected={picked} onPick={() => setSelectedRev(version.rev)} />
                          {withActions && (
                            <div className={classes.rowActions}>
                              <VersionChoices
                                noun={noun}
                                text={text}
                                undoBlockedBy={undoBlockedBy}
                                restore={restore}
                                restoreBlockedBy={restoreBlockedBy}
                                busy={busy}
                                writable={canWrite}
                                download={download}
                                onUndo={() => askWrite('undo', version)}
                                onRestore={() => askWrite('restore', version)}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })
                  )
                }
              </AsyncContent>
            </div>
          </aside>
        </Modal>
      )}

      <Modal
        data-testid="modal"
        data-variant="conflict"
        opened={conflict !== undefined}
        onClose={() => setConflict(undefined)}
        title="This page changed while the history was open"
        size="lg"
      >
        <Stack gap="md" style={{ minWidth: 0 }}>
          <Text size="sm">
            Something wrote to the {noun} after the history was opened, so nothing was changed. Reload to see where the{' '}
            {noun} stands now, then try again.
          </Text>
          {text && (
            <>
              <Text size="sm" fw={500} c="dimmed">
                On disk now
              </Text>
              <pre data-testid="history-conflict-current" className={classes.conflictText}>
                {conflict ?? ''}
              </pre>
            </>
          )}
          <DialogActions>
            <Button data-testid="history-conflict-cancel" variant="default" onClick={() => setConflict(undefined)}>
              Cancel
            </Button>
            <Button
              data-testid="history-conflict-reload"
              onClick={() => {
                setConflict(undefined);
                setToken((seen) => seen + 1);
                onNoteChanged();
              }}
            >
              Reload
            </Button>
          </DialogActions>
        </Stack>
      </Modal>
    </>
  );
}
