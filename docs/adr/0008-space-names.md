# 8. A space's name is written down by a human

Status: accepted.

## Context

A space is served under `/s/<name>/`, so its name is part of every URL of every
note in it.

## Decision

The name is always given: `--space.name` and `name:` in the spaces file are
mandatory.

## Rejected options

- A name derived from the directory: an `mv` of the directory would become a
  site-wide URL change.
