import { createContext, useCallback, useContext, useMemo, useState, type JSX, type ReactNode } from 'react';
import { useLocation } from 'react-router';

import { Sheet, useKeptFocus } from '../components/Sheet';
import { layoutBreakpoints, useBelow } from '../theme';

import { ProfileGroups } from './ProfileGroups';

export interface ProfileOpener {
  open: () => void;
  openOnNext: () => void;
}

const noOpener: ProfileOpener = { open: () => {}, openOnNext: () => {} };

const ProfileOpenerContext = createContext<ProfileOpener>(noOpener);

export function useProfileSheet(): ProfileOpener {
  return useContext(ProfileOpenerContext);
}

const nextEntry = Symbol('next entry');

export function ProfileSheetProvider({ children }: { children: ReactNode }): JSX.Element {
  const phone = useBelow(layoutBreakpoints.phone);
  const { key } = useLocation();
  const [openedOn, setOpenedOn] = useState<string | typeof nextEntry | undefined>(undefined);
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    if (openedOn !== undefined) {
      setOpenedOn(openedOn === nextEntry ? key : undefined);
    }
  }
  if (!phone && openedOn !== undefined) {
    setOpenedOn(undefined);
  }
  const opened = phone && openedOn === key;
  const { returnFocus, keepFocus } = useKeptFocus(opened);
  const close = useCallback(() => setOpenedOn(undefined), []);
  const leave = (): void => {
    keepFocus();
    close();
  };
  const opener = useMemo<ProfileOpener>(
    () => ({ open: () => setOpenedOn(key), openOnNext: () => setOpenedOn(nextEntry) }),
    [key],
  );

  return (
    <ProfileOpenerContext.Provider value={opener}>
      {children}
      <Sheet
        opened={opened}
        onClose={close}
        returnFocus={returnFocus}
        testId="profile-sheet"
        overlayTestId="profile-scrim"
        title="Profile"
      >
        <ProfileGroups onLeave={leave} />
      </Sheet>
    </ProfileOpenerContext.Provider>
  );
}
