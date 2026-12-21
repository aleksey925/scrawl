import { createContext, useContext, useState, type JSX } from 'react';
import { useLocation } from 'react-router';

import { Sheet, SheetTile, SheetTiles, useKeptFocus } from '../components/Sheet';
import { IconCompose, IconFilePlus, IconFolderPlus, IconSearch } from '../icons';
import { useConnection } from '../offline/connection';
import { isDirectoryPath, isEditPath } from '../paths';
import { layout } from '../theme';
import { showToast } from '../toast';

import { Avatar } from './Avatar';
import classes from './BottomBar.module.css';
import { useFileActions } from './fileActionsContext';
import { basenameOf, folderFor } from './naming';
import { spaceLabel, useAccount, useTree } from './NavContext';
import { useProfileSheet } from './ProfileSheet';
import { useSearchControl } from './searchOpener';
import { usePageBarClaimed } from './ShellSlots';

const WriteRightContext = createContext<boolean | undefined>(undefined);

export const WriteRightProvider = WriteRightContext.Provider;

function NewButton({ here }: { here: string }): JSX.Element {
  const actions = useFileActions();
  const { me } = useAccount();
  const blocked = useConnection() === 'offline';
  const [opened, setOpened] = useState(false);
  if (blocked && opened) {
    setOpened(false);
  }
  const { returnFocus, keepFocus } = useKeptFocus(opened);
  const create = (make: (dir: string) => void): void => {
    if (!opened) {
      return;
    }
    keepFocus();
    setOpened(false);
    make(here);
  };

  return (
    <>
      <button
        type="button"
        data-testid="bar-new"
        aria-label="New"
        aria-haspopup="dialog"
        aria-expanded={opened}
        aria-disabled={blocked ? 'true' : undefined}
        className={`${classes.round} ${classes.primary}`}
        onClick={() => {
          if (blocked) {
            showToast('warn', { message: 'No network. Creating needs the server.' });
            return;
          }
          setOpened(true);
        }}
      >
        <IconCompose size={layout.iconSizeRow} aria-hidden />
      </button>
      <Sheet
        opened={opened}
        onClose={() => setOpened(false)}
        testId="new-menu"
        overlayTestId="new-scrim"
        returnFocus={returnFocus}
        title={`Create in ${here === '' ? spaceLabel(me) : basenameOf(here)}`}
      >
        <SheetTiles>
          <SheetTile big testId="new-menu-folder" label="New folder" icon={IconFolderPlus} onClick={() => create(actions.newFolder)} />
          <SheetTile big testId="new-menu-note" label="New note" icon={IconFilePlus} onClick={() => create(actions.newNote)} />
        </SheetTiles>
      </Sheet>
    </>
  );
}

export function BottomBar(): JSX.Element | null {
  const location = useLocation();
  const search = useSearchControl();
  const { me } = useAccount();
  const { currentPath } = useTree();
  const claimed = usePageBarClaimed();
  const profile = useProfileSheet();
  const writeRight = useContext(WriteRightContext);

  if (claimed || isEditPath(location.pathname)) {
    return null;
  }

  const here = folderFor(currentPath, currentPath === '' || isDirectoryPath(location.pathname));

  return (
    <>
      <div data-testid="bar-edge" className={classes.edge} data-print="hide" aria-hidden />
      <nav data-testid="bottom-bar" aria-label="Bottom bar" className={classes.bar} data-print="hide">
        <button
          type="button"
          data-testid="bar-profile"
          aria-label="Profile"
          aria-haspopup="dialog"
          className={classes.round}
          onClick={profile.open}
        >
          <Avatar name={me?.user ?? ''} size={layout.iconSizeAvatar} className={classes.avatar} />
        </button>
        {search !== undefined && (
          <button type="button" data-testid="bar-search" className={classes.search} onClick={() => search.open()}>
            <IconSearch size={layout.iconSizeLarge} aria-hidden />
            <span className={classes.searchText}>Search</span>
          </button>
        )}
        {writeRight === undefined && <span data-testid="bar-new-room" className={classes.room} aria-hidden />}
        {writeRight === true && <NewButton here={here} />}
      </nav>
    </>
  );
}
