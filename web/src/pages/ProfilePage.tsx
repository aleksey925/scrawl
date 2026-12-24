import { useLayoutEffect, type JSX } from 'react';
import { useNavigate } from 'react-router';

import { Page, PageTitle } from '../components/Page';
import { planMotion } from '../components/screenMotion';
import { directoryUrl } from '../paths';
import { layoutBreakpoints, useBelow } from '../theme';
import { standaloneChrome, usePageChrome } from '../shell/PageChrome';
import { ProfileGroups } from '../shell/ProfileGroups';
import { useProfileSheet } from '../shell/ProfileSheet';

import classes from './ProfilePage.module.css';

export function Component(): JSX.Element | null {
  const phone = useBelow(layoutBreakpoints.phone);
  return phone ? <ProfileOnPhone /> : <ProfileScreen />;
}

function ProfileScreen(): JSX.Element {
  usePageChrome(standaloneChrome('Profile'));

  return (
    <Page data-testid="profile-page" variant="list" className={classes.page}>
      <PageTitle testId="profile-title">Profile</PageTitle>
      <ProfileGroups />
    </Page>
  );
}

function ProfileOnPhone(): null {
  const navigate = useNavigate();
  const { openOnNext } = useProfileSheet();
  useLayoutEffect(() => {
    const root = directoryUrl('');
    openOnNext();
    planMotion(root, 'none');
    void navigate(root, { replace: true });
  }, [navigate, openOnNext]);
  return null;
}
