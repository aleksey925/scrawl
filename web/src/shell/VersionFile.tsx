import type { JSX } from 'react';

import { versionFileUrl } from '../api/client';
import type { VersionSide } from '../api/types';
import { fileSize } from '../components/formats';
import { IconDownload } from '../icons';
import { layout } from '../theme';

import { basenameOf } from './naming';
import classes from './VersionFile.module.css';

export interface VersionFileProps {
  path: string;
  rev: string;
  picture: boolean;
  beforeSize: number | undefined;
  afterSize: number | undefined;
  maxSize: number | undefined;
  phone: boolean;
}

interface Shown {
  side: VersionSide;
  label: string;
  size: number;
}

export function VersionFile({ path, rev, picture, beforeSize, afterSize, maxSize, phone }: VersionFileProps): JSX.Element {
  const shown: Shown[] = [];
  if (beforeSize !== undefined) {
    shown.push({ side: 'before', label: 'Before', size: beforeSize });
  }
  if (afterSize !== undefined) {
    shown.push({ side: 'after', label: 'This version', size: afterSize });
  }
  const name = basenameOf(path);

  return (
    <div data-testid="version-file" data-picture={picture ? 'true' : 'false'}>
      {!picture && (
        <p data-testid="version-file-note" className={classes.note}>
          This file cannot be shown here. Download a version to open it.
        </p>
      )}
      <div className={classes.sides}>
        {shown.map((entry) => {
          const url = versionFileUrl(path, rev, entry.side);
          const tooLarge = maxSize !== undefined && entry.size > maxSize;
          return (
            <figure key={entry.side} data-testid={`version-file-${entry.side}`} className={classes.side}>
              <figcaption className={classes.caption}>
                <span className={classes.label}>{entry.label}</span>
                <span data-testid="version-file-size">{fileSize(entry.size)}</span>
              </figcaption>
              {tooLarge ? (
                <p data-testid="version-file-too-large" className={classes.note}>
                  Too large to show or download.
                </p>
              ) : (
                <>
                  {picture && <img className={classes.picture} src={url} alt={`${name}, ${entry.label.toLowerCase()}`} />}
                  <a
                    data-testid="version-file-download"
                    data-phone={phone ? 'true' : 'false'}
                    className={classes.download}
                    href={url}
                    download={name}
                  >
                    <IconDownload size={phone ? layout.iconSizeTool : layout.iconSizeSmall} aria-hidden />
                    Download
                  </a>
                </>
              )}
            </figure>
          );
        })}
      </div>
    </div>
  );
}
