import { createContext, useCallback, useContext, useState, type JSX, type ReactNode } from 'react';

import { Sheet } from '../components/Sheet';
import { layoutBreakpoints, useBelow } from '../theme';

import { ProfileGroups } from './ProfileGroups';

const OpenProfileContext = createContext<() => void>(() => {});

export function useProfileSheet(): () => void {
  return useContext(OpenProfileContext);
}

export function ProfileSheetProvider({ children }: { children: ReactNode }): JSX.Element {
  const phone = useBelow(layoutBreakpoints.phone);
  const [opened, setOpened] = useState(false);
  const open = useCallback(() => setOpened(true), []);
  const close = useCallback(() => setOpened(false), []);

  return (
    <OpenProfileContext.Provider value={open}>
      {children}
      <Sheet opened={opened && phone} onClose={close} testId="profile-sheet" overlayTestId="profile-scrim" title="Profile">
        <ProfileGroups onLeave={close} />
      </Sheet>
    </OpenProfileContext.Provider>
  );
}
