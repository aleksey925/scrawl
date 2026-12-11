import { Menu } from '@mantine/core';
import { useEffect, useState, type JSX } from 'react';

import type { DirListing } from '../api/types';
import { answerKeys, dirOf, useApi, warmDir } from '../api/useApi';
import { IconFilePlus, IconFolderOpen, IconFolderPlus } from '../icons';
import { usePlatform } from '../platform';
import { useOptionalFileActions } from '../shell/fileActionsContext';
import { spaceLabel, useAccount, useTree } from '../shell/NavContext';
import { chromeOf, usePageChrome } from '../shell/PageChrome';
import { layout, layoutBreakpoints, useBelow } from '../theme';

import { AsyncContent } from './AsyncContent';
import { Btn, BtnSplit } from './Btn';
import classes from './DirectoryView.module.css';
import { DirTable } from './DirTable';
import { EmptyState } from './EmptyState';
import { Page, PageTitle } from './Page';
import { NewEntryMenu, usePointerMenu } from './pointerMenu';
import { FieldMenuItem, PopupMenu } from './PopupMenu';

export interface DirectoryViewProps {
  path: string;
}

const warmDelayMs = 300;

const warmedFolders = 10;

export function DirectoryView({ path }: DirectoryViewProps): JSX.Element {
  const { source, prefetch } = usePlatform();
  const { changes } = useTree();
  const state = useApi((signal) => dirOf(source, path, signal), [source, path, changes], answerKeys.dir(path));
  const answered = state.loading ? undefined : state.data;

  useEffect(() => {
    if (!prefetch || answered === undefined) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      for (const sub of answered.entries.filter((listed) => listed.is_dir).slice(0, warmedFolders)) {
        warmDir(source, sub.path);
      }
    }, warmDelayMs);
    return () => window.clearTimeout(timer);
  }, [answered, source, prefetch]);

  return (
    <AsyncContent state={state} testId="dir" page>
      {(dir) => <FolderList path={dir.path} dir={dir} />}
    </AsyncContent>
  );
}

function FolderList({ path, dir }: { path: string; dir: DirListing }): JSX.Element {
  const { canWrite, me } = useAccount();
  const actions = useOptionalFileActions();
  const [adding, setAdding] = useState(false);
  const contextMenu = usePointerMenu<string>();
  const phone = useBelow(layoutBreakpoints.phone);
  const space = spaceLabel(me);
  usePageChrome(chromeOf(dir.breadcrumbs, path === '' ? '' : dir.title, true));
  useEffect(() => setAdding(false), [path]);

  const writable = canWrite && actions !== undefined;
  const drafting = phone ? actions?.draft?.parent === path : adding;
  const newNote = (): void => actions?.newNote(path);
  const newFolder = (): void => {
    if (phone) {
      actions?.newFolder(path);
      return;
    }
    setAdding(true);
  };
  const cancel = (): void => {
    if (phone) {
      actions?.cancelDraft();
      return;
    }
    setAdding(false);
  };
  const submit = async (name: string): Promise<boolean> => {
    if (actions === undefined) {
      return false;
    }
    if (phone) {
      return actions.submitDraft(name);
    }
    const created = await actions.createFolder(path, name);
    if (created) {
      setAdding(false);
    }
    return created;
  };

  return (
    <Page
      data-testid="dir"
      variant="list"
      data-fill
      className={classes.page}
      onContextMenu={writable && !phone ? (event) => contextMenu.onFreeSpace(event, path) : undefined}
    >
      <NewEntryMenu
        menu={contextMenu}
        testId="dir-context-menu"
        onCreate={(kind) => (kind === 'note' ? newNote() : newFolder())}
      />
      {!(phone && path === '') && (
        <div className={classes.head}>
          <PageTitle testId="dir-title">{path === '' ? space : dir.title}</PageTitle>
          {writable && !phone && <NewButton onNote={newNote} onFolder={newFolder} />}
        </div>
      )}
      {(dir.entries.length > 0 || drafting || !phone) && (
        <DirTable path={path} entries={dir.entries} drafting={drafting} onDraftSubmit={submit} onDraftCancel={cancel} />
      )}
      {!drafting && dir.entries.length === 0 && (
        <div className={classes.empty}>
          <EmptyState
            testId="dir-empty"
            icon={IconFolderOpen}
            title="This folder is empty"
            actions={
              writable && (
                <NewButton prefix="dir-empty-new" onNote={newNote} onFolder={newFolder} />
              )
            }
          >
            {canWrite ? 'It holds no notes and no files yet.' : 'There are no files or folders in it.'}
          </EmptyState>
        </div>
      )}
    </Page>
  );
}

function NewMenuItems({ onNote, onFolder, prefix }: { onNote: () => void; onFolder: () => void; prefix: string }): JSX.Element {
  return (
    <Menu.Dropdown data-testid={`${prefix}-menu`}>
      <FieldMenuItem data-testid={`${prefix}-note`} leftSection={<IconFilePlus size={layout.iconSizeSmall} />} onClick={onNote}>
        New note
      </FieldMenuItem>
      <FieldMenuItem
        data-testid={`${prefix}-folder`}
        leftSection={<IconFolderPlus size={layout.iconSizeSmall} />}
        onClick={onFolder}
      >
        New folder
      </FieldMenuItem>
    </Menu.Dropdown>
  );
}

// New: a split button; the main part makes a note, the caret opens the menu.
// The folder's head and its empty state both show one, so each has its own
// test ids: dir-new… and dir-empty-new…
function NewButton({ onNote, onFolder, prefix = 'dir-new' }: { onNote: () => void; onFolder: () => void; prefix?: string }): JSX.Element {
  return (
    <PopupMenu position="bottom-end" offset={4} withinPortal>
      <BtnSplit
        testId={prefix}
        label="New"
        hint="New note (N)"
        onClick={onNote}
        more={
          <Menu.Target>
            <Btn variant="primary" caret testId={`${prefix}-more`} label="More to create" />
          </Menu.Target>
        }
      />
      <NewMenuItems onNote={onNote} onFolder={onFolder} prefix={prefix} />
    </PopupMenu>
  );
}
