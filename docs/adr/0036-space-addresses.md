# 36. Everything a space owns lives under `/s/<name>/`

Status: accepted.

## Context

One server can hold several spaces, and each has its notes, its API and its raw
files. The address has to say which space a request is for.

## Decision

A space is one subtree of addresses, `/s/<name>/`, with its pages, its `/api/`
and its `/raw/` inside, also when it is the only space. The root holds only
what reads no store, such as `/login`, `/static/` and `/ping`, and `/` is a
redirect to the first space. An apps host is the one exception: it serves one
folder of a space at its root ([ADR 25](0025-running-html-apps.md)).

## Rejected options

- The name inside each namespace, `/api/<name>/...` and `/raw/<name>/...`: the
  client's router would need a rule per namespace instead of one base, a
  reverse proxy several rules kept in sync to hand one space elsewhere, and a
  guard could not be put on a space as one prefix.
- The only space, or the first one, at the root as well as under its prefix:
  one space would answer under two addresses, and with an empty base a
  router-relative URL and a physical one look the same, so a mistake between
  them shows only on a server with several spaces.
- The name as the first part of the content path: it collides with real folder
  names, a content path is no longer relative to the root, and the name ends up
  inside the string `store` treats as untrusted.
- `/<name>/` with no `/s/` before it: the names of the global routes, and of
  every one added later, would have to be reserved.

## Consequences

- A new endpoint answers one question, does it read a store, and goes under the
  space or to the root.
