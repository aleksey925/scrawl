import { Modal } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type JSX, type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Link, useNavigate } from 'react-router';

import { api, searchTextOf } from '../api/client';
import type { SearchResponse, SearchSettings } from '../api/types';
import { errorText } from '../api/useApi';
import { Hint } from '../components/Hint';
import { IconFileText, IconSearch, IconX } from '../icons';
import { documentUrl } from '../paths';
import { noOptions, optionDisabled, optionKeys, withOption, type FindOption } from '../reader/findOptions';
import { FindToggles } from '../reader/FindToggles';
import { storedOptions, storeOptions } from '../reader/storedOptions';
import { layout, layoutBreakpoints, useBelow } from '../theme';

import { useRecentNotes, type RecentNote } from './recentNotes';
import picker from './Picker.module.css';
import classes from './Search.module.css';
import { hintOf, SearchResults, targetsOf } from './SearchResults';
import { altKey, keysLabel } from './shortcuts';
import { followKeyboardArea } from './useVisibleArea';

const debounceMs = 200;
const resultLimit = 30;

const settingsKey = 'scrawl.search.settings';
const defaultSettings: SearchSettings = { ...noOptions, titles: false };

const screenAttribute = 'data-search-screen';

function addressOf(): string {
  return window.location.pathname + window.location.search;
}

let startY = 0;
let keyboardUp = false;
const dragLeast = 10;

function fingerDown(event: TouchEvent): void {
  startY = event.touches[0]?.clientY ?? 0;
  keyboardUp =
    document.activeElement instanceof HTMLInputElement &&
    event.currentTarget instanceof HTMLElement &&
    event.currentTarget.dataset.keyboard === 'true';
}

function hideKeyboard(): void {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement) {
    field.blur();
  }
}

function holdStill(event: TouchEvent): void {
  const { target } = event;
  if (!keyboardUp || !(target instanceof Element) || target instanceof HTMLInputElement) {
    return;
  }
  const y = event.touches[0]?.clientY ?? startY;
  if (target.closest(`.${classes.phoneBody}`) !== null && Math.abs(y - startY) >= dragLeast) {
    hideKeyboard();
  }
  if (event.cancelable) {
    event.preventDefault();
  }
}

let unpin: (() => void) | undefined;

function pinScreen(screen: HTMLDivElement | null): (() => void) | undefined {
  if (screen === null) {
    return undefined;
  }
  const root = document.documentElement;
  const scrolled = window.scrollY;
  const address = addressOf();
  root.setAttribute(screenAttribute, '');
  document.body.scrollTop = scrolled;
  const release = (): void => {
    unpin = undefined;
    root.removeAttribute(screenAttribute);
    if (addressOf() !== address) {
      return;
    }
    window.scrollTo({ top: scrolled, behavior: 'instant' });
    queueMicrotask(() => {
      if (addressOf() !== address) {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    });
  };
  unpin = release;
  const unfollow = followKeyboardArea('search', (keyboard) => {
    screen.dataset.keyboard = keyboard ? 'true' : 'false';
  });
  screen.addEventListener('touchstart', fingerDown, { passive: true });
  screen.addEventListener('touchmove', holdStill, { passive: false });
  return () => {
    screen.removeEventListener('touchstart', fingerDown);
    screen.removeEventListener('touchmove', holdStill);
    unfollow();
    if (unpin === release) {
      release();
    }
  };
}

interface Answer {
  query?: string;
  settings?: SearchSettings;
  response?: SearchResponse;
  error?: string;
}

export interface SearchDialogProps {
  initial: string;
  offline: boolean;
  onClose: () => void;
}

export function SearchDialog({ initial, offline, onClose: closeSearch }: SearchDialogProps): JSX.Element {
  const navigate = useNavigate();
  const phone = useBelow(layoutBreakpoints.phone);
  const { notes: recent, clear: clearRecent } = useRecentNotes();
  const [text, setText] = useState(initial);
  const [settings, setSettings] = useState<SearchSettings>(() => storedOptions(settingsKey, defaultSettings));
  const [debounced] = useDebouncedValue(text, debounceMs);
  const [answer, setAnswer] = useState<Answer>({});
  const [active, setActive] = useState<string | undefined>(undefined);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [openPending, setOpenPending] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const onClose = useCallback((): void => {
    unpin?.();
    closeSearch();
  }, [closeSearch]);

  const query = offline ? '' : searchTextOf(debounced, settings);
  const empty = query.trim() === '';
  useEffect(() => {
    setExpanded(new Set());
    setActive(undefined);
    if (query.trim() === '') {
      setAnswer({ query, settings });
      return undefined;
    }
    const controller = new AbortController();
    api.find(query, settings, resultLimit, { signal: controller.signal }).then(
      (response) => setAnswer({ query, settings, response }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setAnswer({ query, settings, error: errorText(error) });
        }
      },
    );
    return () => controller.abort();
  }, [query, settings]);

  const hits = useMemo(() => answer.response?.hits ?? [], [answer.response]);
  const expand = useCallback((path: string): void => setExpanded((prev) => new Set(prev).add(path)), []);
  const targets = useMemo(() => targetsOf(hits, expanded), [hits, expanded]);
  const answered = searchTextOf(text, settings) === query && answer.query === query && answer.settings === settings;

  const go = useCallback(
    (url: string): void => {
      onClose();
      void navigate(url);
    },
    [onClose, navigate],
  );

  useEffect(() => {
    if (!openPending || !answered) {
      return;
    }
    setOpenPending(false);
    const target = targets[0];
    if (target !== undefined) {
      go(target.url);
    }
  }, [openPending, answered, targets, go]);

  useEffect(() => {
    bodyRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const change = (next: SearchSettings): void => {
    storeOptions(settingsKey, next);
    setSettings(next);
  };
  const toggle = (name: FindOption): void => {
    if (!optionDisabled(settings, name)) {
      change(withOption(settings, name));
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.altKey) {
      const name = optionKeys[event.nativeEvent.code];
      if (name !== undefined) {
        event.preventDefault();
        toggle(name);
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const at = targets.findIndex((entry) => entry.key === active);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = targets[Math.min(Math.max(at + step, 0), targets.length - 1)];
      setActive(next?.key);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!answered) {
        setOpenPending(true);
        return;
      }
      const target = targets.find((entry) => entry.key === active) ?? targets[0];
      if (target !== undefined) {
        go(target.url);
      }
    }
  };

  const matches = hits.reduce((sum, row) => sum + row.match_count, 0);

  const icon = <IconSearch size={layout.iconSize} />;
  const input = (
    <input
      data-testid="search-input"
      className={picker.input}
      value={offline ? '' : text}
      autoFocus={!offline}
      data-autofocus={offline ? undefined : true}
      disabled={offline}
      placeholder="Search the space"
      aria-label="Search the space"
      autoComplete="off"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      enterKeyHint="search"
      onChange={(event) => {
        setText(event.currentTarget.value);
        setOpenPending(false);
      }}
      onKeyDown={onKeyDown}
    />
  );
  const toggleButtons = (
    <div className={classes.toggles}>
      <FindToggles options={settings} testIdPrefix="search" className={classes.toggle} onToggle={toggle} />
    </div>
  );
  const titlesChip = (
    <button
      type="button"
      data-testid="search-titles"
      data-on={settings.titles ? 'true' : 'false'}
      aria-pressed={settings.titles}
      className={classes.chip}
      onClick={() => change({ ...settings, titles: !settings.titles })}
    >
      Titles only
    </button>
  );
  const hint = (
    <span data-testid="search-hint" className={classes.hint}>
      {hintOf(settings)}
    </span>
  );
  const stats = answer.response !== undefined && !empty && (
    <span data-testid="search-stats" className={classes.stats}>
      {matches} {matches === 1 ? 'match' : 'matches'} in {hits.length} {hits.length === 1 ? 'note' : 'notes'},{' '}
      {answer.response.elapsed_ms} ms{answer.response.truncated ? ', stopped early' : ''}
    </span>
  );
  const body = (
    <div ref={bodyRef} className={phone ? `${picker.body} ${classes.phoneBody}` : picker.body}>
      {empty ? (
        phone ? (
          <PhoneRecent notes={recent} offline={offline} onOpen={onClose} onClear={clearRecent} />
        ) : (
          <Recent notes={recent} onOpen={onClose} />
        )
      ) : answer.error !== undefined ? (
        <div data-testid="search-error" className={classes.error}>
          {answer.error}
        </div>
      ) : answer.response !== undefined && hits.length === 0 ? (
        <div data-testid="search-empty" className={picker.empty}>
          No notes match that.
        </div>
      ) : (
        <SearchResults
          hits={hits}
          active={active}
          expanded={expanded}
          onExpand={expand}
          onOpen={onClose}
        />
      )}
    </div>
  );

  return (
    <Modal
      opened
      onClose={onClose}
      size={755}
      yOffset="10vh"
      fullScreen={phone}
      withCloseButton={false}
      padding={0}
      trapFocus
    >
      {phone ? (
        <div
          data-testid="search-dialog"
          data-offline={offline ? 'true' : 'false'}
          className={classes.screen}
          ref={pinScreen}
        >
          {body}
          {stats !== false && (
            <div data-testid="search-footer" className={classes.phoneStats}>
              {stats}
            </div>
          )}
          <div data-testid="search-card" role="search" className={classes.card} data-print="hide">
            {!offline && <div className={classes.cardOptions}>{titlesChip}</div>}
            {offline ? (
              <span data-testid="search-offline" className={classes.hint}>
                Search needs the network
              </span>
            ) : (
              hint
            )}
            <div className={classes.fieldRow}>
              {icon}
              {input}
              {!offline && toggleButtons}
              <Hint label="Cancel search">
                <button
                  type="button"
                  data-testid="search-close"
                  className={classes.close}
                  aria-label="Cancel search"
                  onClick={onClose}
                >
                  <IconX size={layout.iconSize} />
                </button>
              </Hint>
            </div>
          </div>
        </div>
      ) : (
        <div data-testid="search-dialog" className={picker.dialog}>
          <div className={picker.inputRow}>
            <div className={picker.field}>
              {icon}
              {input}
              {toggleButtons}
            </div>
          </div>
          <div className={classes.options}>
            {titlesChip}
            {hint}
          </div>
          {body}
          <div data-testid="search-footer" className={picker.footer}>
            <span>
              <kbd>↑↓</kbd>Select
            </span>
            <span>
              <kbd>↵</kbd>Open
            </span>
            <span>
              <kbd>{keysLabel(altKey, 'F')}</kbd>Fuzzy
            </span>
            {stats}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Recent({ notes, onOpen }: { notes: readonly RecentNote[]; onOpen: () => void }): JSX.Element {
  if (notes.length === 0) {
    return (
      <div data-testid="search-recent-empty" className={picker.empty}>
        Type to search every note in the space.
      </div>
    );
  }
  return (
    <div data-testid="search-recent">
      <div className={classes.group}>Recent</div>
      {notes.map((recent) => (
        <Link key={recent.path} data-testid="search-recent-item" to={documentUrl(recent.path)} className={picker.head} onClick={onOpen}>
          <IconFileText size={layout.iconSizeSmall} />
          <span className={picker.title}>{recent.title === '' ? recent.path : recent.title}</span>
          <span className={picker.path}>{recent.path}</span>
        </Link>
      ))}
    </div>
  );
}

interface PhoneRecentProps {
  notes: readonly RecentNote[];
  offline: boolean;
  onOpen: () => void;
  onClear: () => void;
}

function PhoneRecent({ notes, offline, onOpen, onClear }: PhoneRecentProps): JSX.Element {
  if (notes.length === 0) {
    return (
      <div data-testid="search-recent-empty" className={picker.empty}>
        {offline ? 'The notes you open on this device are listed here.' : 'Type to search every note in the space.'}
      </div>
    );
  }
  return (
    <div data-testid="search-recent">
      <div className={classes.recentHead}>
        <span>Recent</span>
        <button type="button" data-testid="search-recent-clear" className={classes.recentClear} onClick={onClear}>
          Clear
        </button>
      </div>
      <div className={classes.rows}>
        {notes.map((recent) => (
          <Link
            key={recent.path}
            data-testid="search-recent-item"
            data-path={recent.path}
            to={documentUrl(recent.path)}
            className={classes.recentRow}
            onClick={onOpen}
          >
            <IconFileText size={layout.iconSizeRow} aria-hidden />
            <span className={classes.recentText}>
              <span className={classes.recentTitle}>{recent.title === '' ? recent.path : recent.title}</span>
              <span className={classes.recentPath}>{recent.path}</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
