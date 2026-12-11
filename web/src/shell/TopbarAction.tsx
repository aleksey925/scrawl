import type { JSX, MouseEvent } from 'react';

import { Btn } from '../components/Btn';
import type { Icon } from '../icons';

export interface TopbarActionProps {
  testId: string;
  label: string;
  to: string;
  icon?: Icon;
  state?: unknown;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
}

export function TopbarAction({ testId, label, icon, to, state, onClick }: TopbarActionProps): JSX.Element {
  if (icon !== undefined) {
    return <Btn variant="ghost" icon={icon} label={label} testId={testId} to={to} state={state} onClick={onClick} />;
  }
  return (
    <Btn variant="ghost" testId={testId} to={to} state={state} onClick={onClick}>
      {label}
    </Btn>
  );
}
