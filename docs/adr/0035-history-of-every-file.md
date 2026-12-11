# 35. History keeps every file a space shows, and Undo is for text alone

Status: accepted. Where it applies: [history](../design/history.md),
[pages](../ui/pages.md).

## Context

History recorded notes and a list of text extensions. A picture, a PDF or a
file with another name had no versions, so a picture saved over by mistake or a
config file edited outside the app could not be brought back. A file's page had
no way to its history.

## Decision

- A local space records every file `store` shows, of any type and size. The
  first start commits all of them.
- A local space leaves out a file its repository ignores. `git add` gets every
  path, stages the rest and exits with 1 for an ignored one, and that exit is
  taken as success. A file git already tracks is staged even when an ignore
  rule names it, as git does. A remote space adds an ignored file with `-f`, as
  what it holds is the copy it pushes.
- A version is shown by its kind: a text file shows its patch, a picture shows
  itself before and after, any other file shows the size of each side, and the
  file of the version is offered as a download.
- Restore writes any version back, the bytes of a file that is not text, under
  the upload cap. Undo stays for a text file alone, which narrows the two
  buttons of [ADR 34](0034-a-change-is-undone-on-its-own.md): a version of any
  other file has Restore only.

## Options turned down

- A list of extensions that get history: a file outside the list had none, and
  the list grew with every case someone hit.
- `-f` in a local space too: it would commit the build output, the logs and the
  secrets the person told git to leave out.
- A `git check-ignore` pass before `git add`: the same result with more code,
  and that command refuses `--literal-pathspecs`, so each path had to go as
  `./<path>` to keep a leading `:` from being read as magic.
- Undo for a picture or another file: `git merge-file` refuses bytes that are
  not text, and a merge of two files that are not text has no meaning.
- A size limit on the first start: a file over it would have no history and
  nothing on the screen would say so.
