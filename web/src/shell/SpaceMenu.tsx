import { Badge, Menu, Text } from '@mantine/core';
import { useEffect, type JSX } from 'react';

import { api, type RequestOptions } from '../api/client';
import type { SpaceEntry } from '../api/types';
import { useApi } from '../api/useApi';
import { PopupMenu } from '../components/PopupMenu';
import { IconCheck, IconEyeOff, IconLogin, IconLogout } from '../icons';
import { whenIdle } from '../idle';
import { goToLogin } from '../login';
import { useReadingCopy } from '../offline/connection';
import { deleteOfflineData } from '../offline/register';
import { storedSpaces } from '../offline/source';
import { layout } from '../theme';

import { spaceLabel, useAccount } from './NavContext';
import { OfflineAccessItem } from './OfflineAccess';
import { useReaderLayout } from './ReaderLayout';
import { ShortcutsMenuItem } from './ShortcutHelp';
import { useKeyboardPlace } from './shortcuts';
import { SpaceButton } from './SpaceButton';
import { SpaceTile } from './SpaceTile';
import { ThemePicker } from './ThemePicker';

export async function signOut(): Promise<void> {
  await api.logout();
  await deleteOfflineData().catch(() => undefined);
  goToLogin();
}

export function SpaceMenu(): JSX.Element {
  const { me } = useAccount();
  const name = spaceLabel(me);

  return (
    <PopupMenu position="top-start" width={layout.menuWidthWide} withinPortal>
      <Menu.Target>
        <SpaceButton name={name} aria-label={`${name}: spaces, theme and account`} />
      </Menu.Target>
      <SpaceMenuDropdown />
    </PopupMenu>
  );
}

export function SpaceMenuDropdown(): JSX.Element {
  const { me } = useAccount();
  const { openShortcuts } = useReaderLayout();
  const keyboard = useKeyboardPlace();
  const fromCopy = useReadingCopy();
  const spaces = useSpaces();
  const current = me?.space;
  const signedIn = me !== undefined && me.user !== '';

  return (
    <Menu.Dropdown data-testid="space-menu-dropdown">
      {signedIn && (
        <Menu.Label>
          <Text data-testid="space-menu-user" size="xs" truncate>
            {me.user}
          </Text>
        </Menu.Label>
      )}
      {spaces.length > 0 && (
        <>
          {spaces.map((entry) => (
            <Menu.Item
              key={entry.name}
              data-testid="space-menu-space-item"
              data-space={entry.name}
              data-current={entry.name === current?.name ? 'true' : 'false'}
              component="a"
              href={entry.url}
              leftSection={<SpaceTile name={entry.label} />}
              rightSection={
                entry.name === current?.name ? (
                  <IconCheck size={layout.iconSizeSmall} />
                ) : entry.read_only ? (
                  <Badge size="xs" variant="light" color="gray">
                    read-only
                  </Badge>
                ) : undefined
              }
            >
              <Text size="sm" truncate>
                {entry.label}
              </Text>
            </Menu.Item>
          ))}
          <Menu.Divider />
        </>
      )}

      <ThemePicker />
      {keyboard && <ShortcutsMenuItem onClick={openShortcuts} />}
      <Menu.Divider />

      {!fromCopy && me?.read_only === true && (
        <Menu.Item
          data-testid="space-menu-readonly"
          disabled
          leftSection={<IconEyeOff size={layout.iconSizeSmall} />}
        >
          Read-only mode
        </Menu.Item>
      )}
      <OfflineAccessItem />
      {!fromCopy && (signedIn ? (
        <Menu.Item
          data-testid="space-menu-signout"
          leftSection={<IconLogout size={layout.iconSizeSmall} />}
          onClick={() => void signOut()}
        >
          Sign out
        </Menu.Item>
      ) : (
        <Menu.Item
          data-testid="space-menu-signin"
          leftSection={<IconLogin size={layout.iconSizeSmall} />}
          onClick={goToLogin}
        >
          Sign in
        </Menu.Item>
      ))}
    </Menu.Dropdown>
  );
}

let knownSpaces: SpaceEntry[] | undefined;

async function spacesOf(fromCopy: boolean, options: RequestOptions): Promise<SpaceEntry[]> {
  const spaces = await (fromCopy ? storedSpaces() : api.spaces(options));
  knownSpaces = spaces;
  return spaces;
}

export function useSpaces(): SpaceEntry[] {
  const fromCopy = useReadingCopy();
  const state = useApi((signal) => spacesOf(fromCopy, { signal }), [fromCopy]);
  return state.data ?? knownSpaces ?? [];
}

export function useSpacesAhead(): void {
  const fromCopy = useReadingCopy();
  useEffect(() => {
    whenIdle(() => {
      if (knownSpaces === undefined) {
        spacesOf(fromCopy, { background: true }).catch(() => undefined);
      }
    });
  }, [fromCopy]);
}
