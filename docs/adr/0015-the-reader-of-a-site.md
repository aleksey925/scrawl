# 15. A site runs the app's reader

Status: accepted.

## Context

A site is a space shown read-only, with no server, and it needs a reader of the
notes as the app does.

## Decision

The reader is one set of components run from two entries: the app's, against
the server, and a site's, against the answers `site` wrote into its pages.

## Rejected options

- A reader of its own for a site, written as Go templates (tried): every fix to
  the app's reader was missing from it: no outline on a phone, nothing marked
  while reading, a tree that forgot its folders.

## Consequences

- What a reader can do without a server reaches a site by being in the reader.
- The reader asks the place it runs in for everything that differs, and the
  build of a site fails when the reader imports anything only the app has.
- A site's answers are built by the same code in `view` as the server's.
