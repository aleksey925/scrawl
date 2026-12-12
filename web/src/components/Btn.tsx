import { forwardRef, type JSX, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';

import { IconChevronDown, type Icon } from '../icons';

import classes from './Btn.module.css';
import { Hint } from './Hint';

export type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type BtnSize = 'sm' | 'md';

export interface BtnProps {
  variant?: BtnVariant;
  size?: BtnSize;
  icon?: Icon;
  caret?: boolean;
  label?: string;
  hint?: string;
  children?: ReactNode;
  fullWidth?: boolean;
  disabled?: boolean;
  testId?: string;
  href?: string;
  download?: string;
  to?: string;
  state?: unknown;
  className?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  [rest: `aria-${string}` | `data-${string}`]: unknown;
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
    className: className === undefined ? classes.btn : `${classes.btn} ${className}`,
    onClick,
  };
  const body = (
    <>
      {BtnIcon !== undefined && <BtnIcon className={classes.icon} aria-hidden />}
      {!iconOnly && <span className={classes.text}>{children}</span>}
      {caret && <IconChevronDown className={classes.caret} aria-hidden />}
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
  size?: BtnSize;
  testId?: string;
  label: string;
  hint?: string;
  onClick: () => void;
  more: ReactNode;
}

export function BtnSplit({ size = 'sm', testId, label, hint, onClick, more }: BtnSplitProps): JSX.Element {
  return (
    <span className={classes.split}>
      <Btn variant="primary" size={size} testId={testId} hint={hint} className={classes.splitMain} onClick={onClick}>
        {label}
      </Btn>
      {more}
    </span>
  );
}
