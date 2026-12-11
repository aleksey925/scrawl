# History

Git-backed versions of the notes and the other files of a space, and how two
versions are compared.

## Recording

- Document history is git and optional: `--history=auto|on|off`, except for a
  remote space, where it is always on, as one that stopped recording would also
  stop pushing. It tracks every file `store` shows, a note, a text file, a
  picture or anything else, as a version of a file is wanted as much as one of
  a note, and the first start commits every one of them, whatever its size
  ([ADR 35](../adr/0035-history-of-every-file.md)). A local space leaves out a
  file its repository ignores: `git add` gets every path, stages the rest and
  exits with 1 for an ignored one, which is taken as success, as every other
  failure exits with 128 ([quirks](../quirks.md#git-and-git-hosts)). That holds
  only with `add.ignoreErrors` set to false and with `--sparse`, which scrawl
  passes, as a file it cannot read, or one outside a sparse checkout, also
  exits with 1 and would be left out unseen. `git add --sparse` came in git
  2.34, so recording needs that git or a newer one. A file the repository
  already tracks is staged even when an ignore rule names it, as git does. A
  remote space adds an ignored file with `-f`, as what it holds is the copy it
  pushes. The repository has to be rooted exactly at the notes root; one that
  merely sits inside another repository is refused, never adopted. Only the
  files an operation names are staged, never a folder, as `git add` of a folder
  stages all it holds, a hidden file too, and never the worktree, because
  ignore rules cannot express what `store` treats as visible: git will not
  descend into an excluded directory, and a `.gitignore` among the notes
  outranks anything scrawl writes. A remote space is the exception: it tracks
  all its clone holds, so it stages a folder whole, and the old path of a moved
  or deleted folder too when the index holds files under it, or a hidden file
  of a moved folder stays behind at the old path and is lost at the new one.
  The store mutation and the commit are one critical section, otherwise a
  second request's commit picks up the first one's write and signs it with the
  wrong actor. That section never holds a network step
  ([locks](remote-sync.md#locks)). A version is read by its blob, because a
  path stops resolving against an older revision once a rename sits in between.
  A failed commit is fatal only for an API token, so an agent never gets a 200
  for a change history missed; a browser save survives it and the page says
  history fell behind. Paths reach git NUL-separated on stdin and never in
  argv, and the tracked set is read as the whole index rather than path by
  path, because a reconcile of a large corpus does not fit in argv.
- A delete is a commit of the paths it names, and the trash it leaves at the
  root, `.scrawl-trash/`, is never staged, so git never tracks it. For the few
  minutes it is kept, `git status` in the notes folder lists it as untracked;
  scrawl adds no ignore rule for it, as nothing of its own goes into a
  repository beyond `.git/info/attributes`. An Undo is a second commit that
  adds the paths back. [storage](storage.md#the-trash)
- Every git call has a deadline: 10 seconds for a write from the app, 5 minutes
  for the first start and for changes made outside the app. As a file of any
  size is recorded, a `git add` can run past it. Git past its deadline gets
  `SIGTERM`, not `SIGKILL`, as git removes its lock files on that signal, and a
  killed git leaves `.git/index.lock`, which fails every later git call until
  someone removes it ([quirks](../quirks.md#git-and-git-hosts)). A git that is
  still running 2 seconds later is killed.
- An adopted repository is not inert. Its config and its `.gitattributes` each
  name a command git would run during an ordinary commit, so hooks go to a
  `core.hooksPath` that can hold none, `core.fsmonitor` is overridden empty,
  and the filter attribute is unset in `.git/info/attributes`, where the last
  matching line wins. Nothing of ours is created inside that repository beyond
  that file, and a symlink standing where it belongs is removed rather than
  written through. Failing to establish any of this stops startup: a repository
  that runs its own command on every commit is not a degraded mode worth
  serving. Diff and log run with `--no-ext-diff` and `--no-textconv`, since a
  diff driver and a textconv filter are commands the repository names too.
  Every git call drops each `GIT_*` variable of the host, because `GIT_DIR`,
  `GIT_INDEX_FILE` or an author override would send a commit somewhere we never
  looked, and `safe.directory` names the exact root, never `*`.
- History answers only for paths the app would serve anyway: a file visible to
  `store`. The list of versions and the file a write goes to are not a folder
  either, while a version and the path a restore reads from only need to be
  visible, as a file renamed away can leave its old path to a folder. Git
  tracks whatever the repository holds, a file the store hides included, so
  without that check the history routes are a second way into the notes with no
  policy on them. The list leaves out every row whose path the store hides, as
  `git log --follow` goes on past a rename into the hidden path and would show
  its name and its commits. A version renamed out of a hidden file is shown as
  written from nothing, is not `undoable`, and its undo is a `409`, so the
  hidden text never reaches the page or a note. A blob is resolved from the
  commit and the path it belonged to, never taken from the request, and a row
  of the log counts only when its path is the one asked for, as
  `git log --follow` on a deleted folder lists every file it held, hidden ones
  too ([quirks](../quirks.md#git-and-git-hosts)). A symlink in a version is no
  file, with no blob and no patch, as what git keeps for it is the path it
  points to, which `store` never shows. The patch of a version is the part of
  `git diff-tree` for that one path, as the path also matches the files of a
  folder that stood there before or after, and it is taken with no rename
  detection, as a file of that folder renamed onto the path, a hidden one too,
  would show its name and its removed lines. Past a copy the list goes on with
  the file it was copied from, as `git log --follow` does, while the copy
  itself is shown as a new file. A restore is bounded by the same size an
  ordinary save takes: a text by the size the editor saves, and bytes that are
  no text, under any name, by the upload cap, and never above the 64 MiB the
  server reads a blob up to, so a larger one is a `413`, as its `raw` side is.

## Undo and restore

- A version offers two writes
  ([ADR 34](../adr/0034-a-change-is-undone-on-its-own.md)). Restore writes the
  version back: the text of a text file, the bytes of any other file. Undo
  takes out only the change the version made: `git merge-file` merges the text
  on disk with the text before the change, over the version's text as the base,
  so the later changes stay. The text on disk is hashed into the repository
  with `hash-object -w` first, as `--object-id` reads objects; until it is
  committed it is a loose object that nothing points to, and git's own gc
  removes it. `--object-id` needs git 2.43, and with an older git every undo is
  a `500`.
- A merge that conflicts is refused with a `409`, and nothing is resolved: a
  conflict marker never reaches a note. Git takes a later change on a line next
  to the undone ones as a conflict too. A version with no change of text to
  take out is a `409` too. `merge-file` reads no attribute and runs no merge
  driver ([quirks](../quirks.md#git-and-git-hosts)), so an adopted repository
  names no command here either.
- The list says what each can do: `restorable` when the version has text and it
  is not the text on disk now, and `undoable` when the version has text both
  before and after its change and the two differ, which leaves out the first
  version, a deletion, a rename alone and a rename out of a path that is no
  text file. Only a text file is merged, by its name on both sides, by its
  bytes on disk and by the bytes of both versions, as `merge-file` on a picture
  writes a broken one and on bytes that are no text fails
  ([ADR 35](../adr/0035-history-of-every-file.md)). The list goes by the name
  alone, so a text file that once held such bytes shows Undo and its undo is a
  `409`. The list of versions carries `text` for that, and `rev`, the revision
  of the file on disk, which the page sends back with a write, as `/api/file/`
  reads no file that is not text. Both are checked against the revision the
  page read, an undo before it merges, along with the size of the text on disk,
  and both write through `store`, under the size a restore takes, and a text is
  formatted as a save is, while bytes that are no text are written as they are,
  as the formatter takes text only.

## Comparing versions

- A version is compared as a reader sees it
  ([ADR 13](../adr/0013-compare-rendered-versions.md)). `htmldiff` takes the
  HTML `render` made of both sides, lines up the top-level blocks by their
  visible text and marks the changed words inside a pair, so a reflowed
  paragraph, a padded table or a formatter's pass is a `format` row and never
  rewritten text. Where a link points and which picture is shown are part of
  that text, and inside a code block the whitespace is too: the same words with
  another indent are another program. Ids are dropped, because both sides share
  one page. A change has two layouts drawn from the same rows, and split is the
  default in the app and in `scrawl diff`: split puts the version before beside
  the one after, block by block, and stacks them below the width two columns
  need. Unified is the note as it reads now, in one column, with a tag beside
  each block that changed: a changed block is one block with its lost words
  struck and its new words marked, which `htmldiff` builds as `Inline`, and a
  removed block is struck through. The patch stays beside them as the `Source`
  view, which on a touch screen goes down in its box and sideways in the patch
  inside it, for the reason the editor with wrap off does
  ([quirks](../quirks.md#ios-and-safari)), and a version too large or too slow
  to compare still answers with the patch alone.
- A version of a file that is not a note is shown by its kind, which the server
  sends as `type`. A text file shows its patch alone, as there is no page to
  render. A note or a text file with a side above the 64 MiB the server reads a
  blob up to is a `413`, checked by size before it is read. A version whose
  patch is over the 2 MiB the server reads it up to is answered as any other
  file, so a large text file and a note rewritten as a whole still show and
  download. A picture and any other file are answered with the size of each
  side from `git cat-file -s`, so a version never reads a large file to show
  it. A picture shows the file before the change and the file of the version,
  from `?raw=before` and `?raw=after` on the version, served with the headers
  and the policy of `/raw/`. Any other file shows the size of each side. The
  file of the version is offered as a download from `?raw=after`, beside the
  actions of the version. A side above the 64 MiB, which the server sends as
  `max_size`, shows its size alone, as its raw read is a `413`. The picture on
  a file's page carries the time of its last change in its query, as `/raw/` is
  cached for minutes and a restore would show the old picture.
- The editor's Changes compares the text in the editor with the text last
  saved, through `POST /api/compare`, which takes both and answers with the
  rows. Both sides are rendered as the preview is, under its size cap each and
  outside the page cache, since an unsaved text is never asked for again.
  Unlike a version, a failure has no patch to fall back to and is an error.
- The diff markup is written twice, by `web/src/diff/RenderedDiff.tsx` and by
  the templates of `page`, and `web/src/diff/diff.css` styles both. A change to
  one is a change to the other, folding included. The app puts the rows of an
  unchanged stretch on the page only when it is first opened, so their formulas
  and diagrams are not drawn before someone looks; the markup is then the same.
