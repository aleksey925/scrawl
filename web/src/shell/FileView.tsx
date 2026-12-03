import { ActionIcon, Button, Menu } from '@mantine/core';
import { useEffect, useRef, useState, type JSX, type MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';

import type { FilePageResponse } from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { Hint } from '../components/Hint';
import { absoluteTime, fileSize, shortTime } from '../components/formats';
import { Page, PageTitle } from '../components/Page';
import { FieldMenuItem, menuRectOf, PopupMenu } from '../components/PopupMenu';
import { SheetRow } from '../components/Sheet';
import {
  IconDots, IconDownload, IconEdit, IconFileOff, IconHistory, IconLink, IconMoveTo, IconPencil, IconPlay, IconTrash,
} from '../icons';
import { historyUrl, runState } from '../paths';
import { usePlatform } from '../platform';
import { useDocumentControls } from '../reader/useDocumentControls';
import { openViewer } from '../reader/viewer';
import { layout, layoutBreakpoints, useAtLeast, useBelow } from '../theme';

import { Capsule, CapsuleAction } from './Capsule';
import { useFileActions } from './fileActionsContext';
import classes from './FileView.module.css';
import { useAccount } from './NavContext';
import { chromeOf, usePageChrome } from './PageChrome';
import { PageSheet } from './PageSheet';
import { useRunInTab } from './runInTab';
import { PageActions, PageBar } from './ShellSlots';
import { TopbarAction } from './TopbarAction';

export function FileView({ file }: { file: FilePageResponse }): JSX.Element {
  const { physicalUrl } = usePlatform();
  const raw = physicalUrl(file.raw_url);
  usePageChrome(chromeOf(file.breadcrumbs, file.name, true));
  const phone = useBelow(layoutBreakpoints.phone);

  return (
    <>
      {phone ? (
        <FileBar file={file} raw={raw} />
      ) : (
        <PageActions>
          <FileActionsBar file={file} raw={raw} />
        </PageActions>
      )}
      <Page data-testid="file" data-type={file.type} variant={file.type === 'text' ? 'text' : 'note'}>
        <PageTitle testId="file-title">{file.name}</PageTitle>
        {file.type === 'image' && <Picture key={raw} file={file} raw={raw} />}
        {file.type === 'text' && <TextLines file={file} />}
        {file.type === 'other' && (
          <>
            <Meta file={file} />
            <EmptyState
              testId="file-other"
              icon={IconFileOff}
              title="This file cannot be shown here"
              actions={
                <Button
                  data-testid="file-other-download"
                  component="a"
                  href={raw}
                  download={file.name}
                  leftSection={<IconDownload size={layout.iconSizeSmall} />}
                >
                  Download
                </Button>
              }
            >
              It is not a picture and not text this page can show.
            </EmptyState>
          </>
        )}
      </Page>
    </>
  );
}

function Meta({ file, kind }: { file: FilePageResponse; kind?: string }): JSX.Element {
  return (
    <div data-testid="file-meta" className={classes.meta}>
      {kind !== undefined && <span>{kind}</span>}
      <span>{fileSize(file.size)}</span>
      <span title={absoluteTime(file.mod_time)}>Edited {shortTime(file.mod_time)}</span>
    </div>
  );
}

const smallPicture = 128;

function Picture({ file, raw }: { file: FilePageResponse; raw: string }): JSX.Element {
  const image = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | undefined>(undefined);
  const pixels = size === undefined ? undefined : `${size.width} × ${size.height} px`;
  const scale = size === undefined || size.width === 0 ? 1 : Math.max(1, Math.floor(smallPicture / Math.max(size.width, size.height)));
  const type = file.name.replace(/^.*\./, '').toUpperCase();
  const closeViewer = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      closeViewer.current?.();
      closeViewer.current = null;
    },
    [raw],
  );

  return (
    <>
      <Meta file={file} kind={pixels === undefined ? `${type} image` : `${type} image, ${pixels}`} />
      <button
        type="button"
        data-testid="file-preview"
        className={classes.preview}
        aria-label={`Open ${file.name} full size`}
        onClick={() => {
          if (image.current !== null) {
            closeViewer.current = openViewer([image.current], image.current);
          }
        }}
      >
        <img
          ref={image}
          src={`${raw}?v=${encodeURIComponent(file.mod_time)}`}
          alt={file.name}
          style={scale > 1 && size !== undefined ? { width: size.width * scale, imageRendering: 'pixelated' } : undefined}
          onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        />
      </button>
      <p className={classes.hint}>
        Click the picture to see it full size.
      </p>
    </>
  );
}

function TextLines({ file }: { file: FilePageResponse }): JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  const html = file.html ?? '';
  const lines = file.lines ?? 0;
  useDocumentControls(root, html, () => undefined);

  return (
    <>
      <Meta file={file} kind={`${file.language ?? 'Text'}, ${lines} ${lines === 1 ? 'line' : 'lines'}`} />
      <div ref={root} data-testid="file-code" className={`markdown-document ${classes.code}`}>
        <div
          className="code-block"
          data-lang={file.language}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </>
  );
}

function FileActionsBar({ file, raw }: { file: FilePageResponse; raw: string }): JSX.Element {
  const { canWrite, me } = useAccount();
  const location = useLocation();
  const navigate = useNavigate();
  const actions = useFileActions();
  const runInTab = useRunInTab();
  const wide = useAtLeast(layoutBreakpoints.compactTopbar);
  const runHere =
    runInTab === undefined
      ? undefined
      : (event: MouseEvent<HTMLElement>): void => {
          event.preventDefault();
          runInTab(file.path);
        };

  return (
    <>
      {canWrite && file.edit_url !== undefined && <TopbarAction testId="file-edit" label="Edit" to={file.edit_url} />}
      {file.run_url !== undefined && <TopbarAction testId="file-run" label="Run" icon={IconPlay} to={file.run_url} state={runState(location)} onClick={runHere} />}
      {wide && me?.history_on === true && (
        <TopbarAction testId="file-history" label="History" icon={IconHistory} to={historyUrl(file.path)} />
      )}
      <Hint label="Download">
        <ActionIcon
          data-testid="file-download"
          component="a"
          href={raw}
          download={file.name}
          variant="subtle"
          color="gray"
          size="lg"
          aria-label="Download"
        >
          <IconDownload size={layout.iconSize} />
        </ActionIcon>
      </Hint>
      <PopupMenu position="bottom-end" width={layout.menuWidth} withinPortal>
        <Menu.Target>
          <ActionIcon data-testid="file-menu" variant="subtle" color="gray" size="lg" aria-label="More actions">
            <IconDots size={layout.iconSize} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown data-testid="file-menu-dropdown">
          {me?.history_on === true && (
            <Menu.Item
              data-testid="file-menu-history"
              leftSection={<IconHistory size={layout.iconSizeSmall} />}
              onClick={() => void navigate(historyUrl(file.path))}
            >
              History
            </Menu.Item>
          )}
          <Menu.Item
            data-testid="file-menu-copy-link"
            leftSection={<IconLink size={layout.iconSizeSmall} />}
            onClick={() => actions.copyLink(file.path, false)}
          >
            Copy link
          </Menu.Item>
          {canWrite && (
            <>
              <FieldMenuItem
                data-testid="file-menu-rename"
                leftSection={<IconEdit size={layout.iconSizeSmall} />}
                onClick={() => actions.startRename(file.path, false, 'page')}
              >
                Rename
              </FieldMenuItem>
              <Menu.Item
                data-testid="file-menu-move"
                leftSection={<IconMoveTo size={layout.iconSizeSmall} />}
                onClick={(event) => actions.moveTo(file.path, menuRectOf(event.currentTarget))}
              >
                Move to
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item
                data-testid="file-menu-delete"
                color="red"
                leftSection={<IconTrash size={layout.iconSizeSmall} />}
                onClick={() => actions.remove(file.path)}
              >
                Delete
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </PopupMenu>
    </>
  );
}

function FileBar({ file, raw }: { file: FilePageResponse; raw: string }): JSX.Element {
  const { canWrite, me } = useAccount();
  const location = useLocation();
  const navigate = useNavigate();
  const runInTab = useRunInTab();
  const [menuOpened, setMenuOpened] = useState(false);
  const runUrl = file.run_url;
  const closeMenu = (): void => setMenuOpened(false);

  return (
    <>
      <PageBar>
        <Capsule testId="file-bar" label="File" kind="actions">
          {runUrl !== undefined && (
            <CapsuleAction
              testId="file-bar-run"
              label="Run"
              icon={IconPlay}
              onClick={() => {
                if (runInTab === undefined) {
                  void navigate(runUrl, { state: runState(location) });
                } else {
                  runInTab(file.path);
                }
              }}
            />
          )}
          {canWrite && file.edit_url !== undefined && (
            <CapsuleAction testId="file-bar-edit" label="Edit" icon={IconPencil} to={file.edit_url} />
          )}
          <CapsuleAction
            testId="file-menu"
            label="More actions"
            icon={IconDots}
            expanded={menuOpened}
            onClick={() => setMenuOpened(true)}
          />
        </Capsule>
      </PageBar>
      <PageSheet
        path={file.path}
        title={file.name}
        testPrefix="file-menu"
        opened={menuOpened}
        onClose={closeMenu}
        lead={
          <>
            <SheetRow testId="file-download" icon={IconDownload} label="Download" href={raw} download={file.name} onClick={closeMenu} />
            {me?.history_on === true && (
              <SheetRow testId="file-menu-history" icon={IconHistory} label="History" to={historyUrl(file.path)} onClick={closeMenu} />
            )}
          </>
        }
      />
    </>
  );
}
