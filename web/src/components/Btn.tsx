import { forwardRef, type JSX, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';

import type { Icon } from '../icons';

import classes from './Btn.module.css';
import { Hint } from './Hint';

export type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type BtnSize = 'sm' | 'md';

export interface BtnProps {
  variant?: BtnVariant;
  size?: BtnSize;
  icon?: Icon;
  // a chevron after the text: the button opens a menu
  caret?: boolean;
  // the accessible name; for a button without children it is also its hint
  label?: string;
  // a hover hint for a button with text
  hint?: string;
  children?: ReactNode;
  fullWidth?: boolean;
  disabled?: boolean;
  testId?: string;
  title?: string;
  href?: string;
  download?: string;
  to?: string;
  state?: unknown;
  className?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  // whatever else a menu target passes on (aria-expanded, data-expanded…)
  [rest: `aria-${string}` | `data-${string}`]: unknown;
}

function Caret(): JSX.Element {
  return (
    <svg className={classes.caret} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export const Btn = forwardRef<HTMLElement, BtnProps>(function Btn(props, ref): JSX.Element {
  const {
    variant = 'secondary',
    size = 'sm',
    icon: BtnIcon,
    caret = false,
    label,
    hint,
    children,
    fullWidth = false,
    disabled = false,
    testId,
    title,
    href,
    download,
    to,
    state,
    className,
    onClick,
    ...rest
  } = props;
  const iconOnly = children === undefined || children === null;
  const common = {
    ...rest,
    'data-testid': testId,
    'data-variant': variant,
    'data-size': size,
    'data-icon-only': iconOnly ? 'true' : undefined,
    'data-full': fullWidth ? 'true' : undefined,
    'aria-label': iconOnly ? label : undefined,
    title,
    className: className === undefined ? classes.btn : `${classes.btn} ${className}`,
    onClick,
  };
  const body = (
    <>
      {BtnIcon !== undefined && <BtnIcon className={classes.icon} aria-hidden />}
      {!iconOnly && <span className={classes.text}>{children}</span>}
      {caret && <Caret />}
    </>
  );
  let el: JSX.Element;
  if (to !== undefined) {
    el = (
      <Link ref={ref as Ref<HTMLAnchorElement>} to={to} state={state} {...common}>
        {body}
      </Link>
    );
  } else if (href !== undefined) {
    el = (
      <a ref={ref as Ref<HTMLAnchorElement>} href={href} download={download} {...common}>
        {body}
      </a>
    );
  } else {
    el = (
      <button ref={ref as Ref<HTMLButtonElement>} type="button" disabled={disabled} {...common}>
        {body}
      </button>
    );
  }
  const shown = iconOnly ? label : hint;
  return shown !== undefined ? <Hint label={shown}>{el}</Hint> : el;
});

export interface BtnSplitProps {
  variant?: BtnVariant;
  testId?: string;
  label: string;
  hint?: string;
  onClick: () => void;
  // the menu target: a Btn rendered by the caller inside Menu.Target
  more: ReactNode;
}

export function BtnSplit({ variant = 'primary', testId, label, hint, onClick, more }: BtnSplitProps): JSX.Element {
  const main = (
    <Btn variant={variant} testId={testId} className={classes.splitMain} onClick={onClick}>
      {label}
    </Btn>
  );
  return (
    <span className={classes.split} data-variant={variant}>
      {hint === undefined ? main : <Hint label={hint}>{main}</Hint>}
      {more}
    </span>
  );
}

export const btnClasses = classes;
