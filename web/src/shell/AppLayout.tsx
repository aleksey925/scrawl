import { useEffect, useMemo, useState, type JSX, type ReactNode } from 'react';
import { Outlet } from 'react-router';

import { installUnauthorizedHandler } from '../api/client';
import type { MeResponse } from '../api/types';
import { goToLogin } from '../login';
import { useReadingCopy } from '../offline/connection';
import { offlineMe, storedMe } from '../offline/source';
import { documentPage, editPage, preloadPage } from '../pagePreloads';

import { BottomBar, WriteRightProvider } from './BottomBar';
import { preloadDialogs } from './dialogChunks';
import { ReaderExtensionsProvider, type ReaderExtensions } from './extensions';
import { FileActionsProvider } from './FileActions';
import { NavProvider, useAccount, writableBy } from './NavContext';
import { NetworkGate } from './NeedsNetwork';
import { OfflineMark } from './OfflineMark';
import { ProfileSheetProvider } from './ProfileSheet';
import { ReaderLayout, type ReaderChrome } from './ReaderLayout';
import { ResetProvider } from './ResetProvider';
import { RowMenu } from './RowMenu';
import { RunLink } from './RunLink';
import { SearchProvider } from './SearchProvider';
import { SpaceAlerts } from './SpaceAlerts';
import { SpaceMenu, useSpacesAhead } from './SpaceMenu';
import { SyncControl } from './SyncControl';
import { useMe, type MeState } from './useMe';

const extensions: ReaderExtensions = { RowMenu, RunLink, filePages: true };

const chrome: ReaderChrome = {
  sidebarFoot: <SpaceMenu />,
  topbarEnd: (
    <>
      <OfflineMark />
      <SyncControl />
    </>
  ),
  phoneBottom: <BottomBar />,
};

export function AppLayout(): JSX.Element {
  useEffect(() => installUnauthorizedHandler('shell', goToLogin), []);
  useEffect(preloadDialogs, []);

  return (
    <SpaceNavProvider>
      <ReaderExtensionsProvider value={extensions}>
        <ReaderLayout chrome={chrome} providers={AppProviders} banner={<SpaceAlerts />}>
          <PagePreloads />
          <NetworkGate>
            <Outlet />
          </NetworkGate>
        </ReaderLayout>
      </ReaderExtensionsProvider>
    </SpaceNavProvider>
  );
}

function PagePreloads(): null {
  const { canWrite } = useAccount();
  useEffect(() => preloadPage(documentPage), []);
  useSpacesAhead();
  useEffect(() => {
    if (canWrite) {
      preloadPage(editPage);
    }
  }, [canWrite]);
  return null;
}

function AppProviders({ children }: { children: ReactNode }): JSX.Element {
  return (
    <ResetProvider>
      <FileActionsProvider>
        <SearchProvider>
          <ProfileSheetProvider>{children}</ProfileSheetProvider>
        </SearchProvider>
      </FileActionsProvider>
    </ResetProvider>
  );
}

function useStoredMe(wanted: boolean): MeResponse | undefined {
  const [stored, setStored] = useState<MeResponse | undefined>(undefined);
  useEffect(() => {
    if (!wanted) {
      return undefined;
    }
    let current = true;
    void storedMe().then((me) => {
      if (current) {
        setStored(me);
      }
    });
    return () => {
      current = false;
    };
  }, [wanted]);
  return stored;
}

function SpaceNavProvider({ children }: { children: ReactNode }): JSX.Element {
  const live = useMe();
  const fromCopy = useReadingCopy();
  const stored = useStoredMe(fromCopy && live.me === undefined);
  const me = fromCopy ? live.me ?? stored : live.me;
  const status = useMemo<MeState>(() => {
    if (!fromCopy) {
      return live;
    }
    return { me: me === undefined ? undefined : offlineMe(me), refreshMe: live.refreshMe };
  }, [fromCopy, live, me]);
  return (
    <WriteRightProvider value={me === undefined ? undefined : writableBy(me)}>
      <NavProvider status={status}>{children}</NavProvider>
    </WriteRightProvider>
  );
}
