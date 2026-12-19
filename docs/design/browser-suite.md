# End to end tests

Playwright drives a real Chromium against a real `scrawl` binary, in two
profiles: desktop at 1440x900, and an iPhone 13 at 390x844 with touch and a
mobile user agent. A third profile runs `site.spec.js` in Firefox, which shares
other things than Chromium between pages opened from disk. They are
playwright's own "projects", which have nothing to do with scrawl's spaces.

The suite drives the react app. The one page the server renders itself is the
sign-in form.

`site.spec.js` writes a site with `scrawl site` and reads it from disk and from
a small static server under a path of its own. It runs no instance of the
server and takes `test` from playwright directly. The test of Back launches a
whole Chromium with the page cache on: playwright turns that cache off and its
headless shell has none, so with the defaults the page was always loaded again.
A page out of that cache fires no `load` event, so Back there waits only for
`commit`. The test of a rename field while the window is away launches a whole
Chromium too and turns off playwright's focus emulation after the last `goto`,
as a `goto` can turn it back on: with it, or in the headless shell, a page
never loses the window's focus.

The suite starts the binary itself. Every other spec takes `test` from
`e2e/support/test.js`, which brings up five instances for each Playwright
worker before its first test, each against its own throwaway copy of the corpus
made by `e2e/support/serve.js`, so a run never touches the source tree and two
workers never share a tree. The ports below are the first worker's; worker `N`
adds `10 * N` to each:

- `127.0.0.1:8731` - normal mode, used by nearly every spec
- `127.0.0.1:8732` - `--read-only --history=on`, used by `readonly.spec.js` and
  by the read-only half of `history.spec.js`
- `127.0.0.1:8733` - `--upload-dir=attachments --space.format-on-save=off`, one
  upload test and the specs that need a save left as it was written
- `127.0.0.1:8734` - `--history=on`, used by `history.spec.js`
- `127.0.0.1:8735` - the only one started from a `--spaces-file` file, with
  four spaces, used by `spaces.spec.js` and `sync.spec.js`

All five run with authentication on, user `e2e`, password `e2e-secret-pass`,
and a second user `e2e-other` with the same password, which `offline.spec.js`
signs in to check that a copy never passes to the next user. Every instance
passes `--history` explicitly: left to the default a machine without git would
silently serve without versions.

### The multi-space instance

Its four spaces are what the boundary between them is tested against, and two
of them are git clones of bare repositories the launcher seeds beside the work
directory, so the remote mode runs with no network:

- `notes` - the fixture copy, like every other instance
- `team` - a second local folder with a tree of its own, so a spec about two
  spaces cannot be fooled by a document both of them hold
- `wiki` - a clone with `pull: 2s`, for the ticker
- `hooked` - a clone with `pull: 0` and a webhook secret, so a note that
  appears there appeared because a delivery arrived and for no other reason

`e2e/support/git.js` is what a spec uses to move the origin: `pushToOrigin` is
a second writer, and `breakOrigin` moves the repository aside rather than
changing the space's configuration, which is what a remote going away actually
looks like.

## Where the app answers

Every space owns one contiguous subtree, `/s/<name>/`, and the handful of
routes that read no store answer at the root. `routesFor(space)` in
`e2e/support/env.js` builds both halves and no spec writes a url by hand:

```js
routes.doc("db/notes.md"); // /s/notes/doc/db/notes.md
routes.dir("db"); // /s/notes/doc/db/
routes.edit("db/notes.md"); // /s/notes/edit/db/notes.md
routes.draft("db/untitled.md"); // /s/notes/edit/db/untitled.md?draft
routes.search("индексы"); // /s/notes/search?q=...
routes.api("/me"); // /s/notes/api/me
routes.hook(); // /s/notes/hook
routes.login(); // /login, which is global
```

`routes` is the default space's set. An instance carries its own under
`inst.url`, and one per space under `inst.spaces[name]`, both absolute, for a
spec that drives an instance other than the one playwright's `baseURL` points
at.

`apps.spec.js` is the one spec that builds urls itself: it opens the shared
instance at `127.0.0.1` and again at `scrawl.localhost`, the same server under
a name whose app frames are same-site, and at `localhost`, and writes the run
screen url, `/s/<name>/run/<path>`, from the space prefix. For a plain http
address of the network it opens the instance at `scrawl.lan` in a Chromium of
its own, launched with `--host-resolver-rules` that send that name to
`127.0.0.1`.

`routes.contentHref()` is the href the renderer writes into note html. It
carries the space prefix, because the browser would fetch it directly; the app
recognises it and routes the click itself.

Signing in goes through the server rendered form, which is the only login
screen there is. An anonymous visitor of any app url is handed
`/login?from=<url>` and comes back to where they were going, and signing out is
a full page load to the same form.

## Selectors and strings

Every control carries a `data-testid` and its state sits on a data attribute
beside it (`data-current`, `data-dirty`, `data-state`, `data-open`,
`data-active`, `data-selected`, `data-kind`, `data-done`). They spell out
`"true"` and `"false"`, so a spec asserts the negative without `:not()`.
Nothing inside a rendered note is addressed by id: a heading becomes an element
id, and `pages.spec.js` keeps a note that claims the names of the chrome to
prove it stays out of the way.

Asserted interface strings live in `e2e/support/text.js`, so a wording change
is one edit there.

## Fixtures

The suite runs against `examples/data`, the notes in this repository, on every
machine.

No spec names a document. `e2e/support/docs.js` maps a role - the document with
an outline, the folder without an index, the word that is found in more than
one page - onto a path in that tree, and the specs ask for roles. A new spec
that needs something new adds the role there instead of hard coding another
path.

The sample notes are also what `make run` shows and what the screenshots are
taken from, so they change. A test that needs exact content writes its own
files, as a spec does with `writeFixture` and the PlantUML test of Go with
`internal/plantuml/testdata/examples`.

## The editor

The editor is codemirror, so there is no field with a value to set or read.
`e2e/support/helpers.js` carries the two ways around that:

- `setSource(page, text)` selects everything and inserts the text as one input
  event, which goes in byte for byte. Typing it would run through the markdown
  keymap, which continues lists and indents blocks.
- `sourceText(page)` reads the rendered lines back. Codemirror only renders
  what is on screen, so it answers for the scratch documents the specs write
  and not for a long one; anything about bytes is asserted against the file on
  disk.

## Running

`node_modules` is deliberately not part of the repository:

```
make deps
make e2e
```

`make deps` installs the node modules and the Chromium and Firefox this version
of Playwright wants. The browser is kept per machine and per Playwright
version, so a fresh machine or a version bump needs `make deps` again; without
it every test fails with the same "Executable doesn't exist" error. `make e2e`
builds the binary and runs the suite.

`dist/` is one directory. When the checkout is shared - a container beside the
host - a build on one side swaps the binary under a run on the other, so point
one of them at a binary of its own:

```
cd e2e && SCRAWL_E2E_BINARY=/tmp/scrawl npx playwright test
```

With Playwright already installed somewhere else, point `NODE_PATH` at it
instead of installing again:

```
cd e2e && NODE_PATH=/path/to/playwright/node_modules \
  /path/to/playwright/node_modules/.bin/playwright test
```

Add `--project=desktop` or `--project=mobile` to run one profile, and a file
name or `-g <pattern>` to run part of the suite. Playwright runs half as many
workers as the machine has cores, `--workers=N` changes that.

## Knobs

| variable                  | meaning                                                   | default              |
| ------------------------- | --------------------------------------------------------- | -------------------- |
| `SCRAWL_E2E_WORK`         | where the copies, the config files and the server logs go | `$TMPDIR/scrawl-e2e` |
| `SCRAWL_E2E_PORT`         | port of the normal instance                               | `8731`               |
| `SCRAWL_E2E_PORT_RO`      | port of the read-only instance                            | `8732`               |
| `SCRAWL_E2E_PORT_SHARED`  | port of the `--upload-dir` instance                       | `8733`               |
| `SCRAWL_E2E_PORT_HISTORY` | port of the `--history=on` instance                       | `8734`               |
| `SCRAWL_E2E_PORT_MULTI`   | port of the multi-space instance                          | `8735`               |
| `SCRAWL_E2E_SHOTS`        | where the step screenshots go                             | `e2e/screenshots`    |

The ports are the first worker's, worker `N` adds `10 * N` to each.

Server logs are the first place to look at a failure. Each worker keeps its own
under `$TMPDIR/scrawl-e2e/worker-N/`: `main.log`, `readonly.log`, `shared.log`,
`history.log` and `multi.log`. The worker that ran a test is in the HTML
report, and the step screenshots carry it as a `wN-` prefix. The generated
config of the multi instance is `multi.yml` in the same folder, which is worth
reading when a space starts in a state nobody expected.

## Notes

- The tests of one desktop file run in order in one worker, because they share
  the trees of that worker and some lean on what the one before wrote. The
  mobile profile is one file whose tests do not, so they spread over every
  worker, and so do those of `offline.spec.js`, each of which writes its own
  files and removes them: in order, that file alone took as long as the rest of
  the suite. A worker that replaces a crashed one starts its servers again from
  a fresh copy. Before it starts a server, the launcher stops any server left
  on that port: a worker can die without its teardown, and a server left behind
  answered the readiness probe in place of the new one, so every spec drove an
  old tree. Git runs with the same cleaned environment the binary gives its own
  children, so nothing set on the host changes how the origins are seeded.
- Specs that write create their own scratch documents under an `e2e-*` folder
  and remove them again, so the corpus copy stays as it was copied. The ones
  that break a git origin restore it in an `afterEach` and wait for the space
  to be in step again, so the next spec never inherits a broken remote. A
  document a spec writes into a space with history gets a new name and new text
  on every run: git follows a rename, so a new file with the bytes of a deleted
  one is that old file again with all its versions, and a save of bytes the
  file already holds commits nothing. A corpus note that cannot be deleted,
  like the root `index.md`, gets a stamp in its text, and a note the webhook
  must bring in gets a name of its own per run.
- The mobile specs send a swipe as touch events made inside the page, not
  through playwright's touchscreen: Chromium holds back a move the protocol
  sends inside its slop, so a short first step never reached the page, and a
  touch sent through the protocol never sets `:active` in a headless browser. A
  tap that must land while the page is still moving, and the release of a
  swipe, are sent at once: `tap` waits for the element and can land after the
  move, and a slow runner stretched the release past the window its speed is
  read over. A swiped page leaves as a copy with no test ids, but with its
  text: a locator by text right after a swipe can find the copy, so a spec
  waits for `[data-leaving]` to be gone or finds the page by a test id.
- A flick whose speed a spec checks carries its own timestamps: a busy runner
  sent the moves further apart, and the flick read as a slow drag. A tab tapped
  while the copy leaves is tapped once the way back has started, with the
  page's animations slowed down by the protocol: on a busy runner the 200ms
  leave was over before the tap, or the tap came before the way back.
- A tap on a picture of a note waits for the diagrams and the formulas of the
  note to be drawn: they are drawn after the note is shown and push the picture
  down, so a tap aimed before that lands beside it.
- A route of `apps.spec.js` that holds or fails a file of an app names the
  app's host: the file page of scrawl asks for the same file names under
  `/api/page/`, and a bare name caught those requests too. The 401 that purges
  the copy while a refresh is in flight waits for that refresh to ask for its
  file: the app's own page asks for the stylesheet too, and its 401 came first
  at times and ended the refresh before it asked for anything.
- A poll reads a field with `?.` when the thing that holds it can be missing
  for a moment, as the state of the offline copy is while a round changes its
  owner: an error thrown inside `expect.poll` ends the poll at once.
- A wait waits for the thing itself and never for an event that has already
  fired. After a navigation the helpers wait for the network to go quiet,
  because `waitForLoadState('load')` answers for the page being left; a
  shortcut is pressed only after the bundle has mounted, because a key pressed
  before is lost; a phone's menu is measured only once it has finished growing.
- A spec that fails the chunk of the diagram engine gets one reload of the
  page, as the app takes a chunk that does not load for a stale bundle. It
  waits for the diagram's error, which only the page after the reload shows,
  and not for the network to go quiet: in a full run it once did not go quiet
  for the whole test.
- A delay the app waits before it shows something, like the 400ms of a hint, is
  measured in the page, from the time of the event to the time the thing
  appeared: a busy runner stretched a check of 250ms made from the test past
  the 400ms.
- A spec that scrolls a site's note it has just moved to presses a key first.
  For a moment after a move the reader keeps putting the note at its top until
  the person wheels, touches, points or types, and a scroll by script is none
  of these. A wheel does not do: playwright returns before the wheel has
  reached the page, and a late one moved the next note.
- A spec that holds the chunk of a note's page or of the editor's sets the hold
  before the first `goto`: the app loads both while the browser is idle, and
  the browser keeps a module it has once loaded or failed to load, so a hold
  set later catches nothing.
- The route tests load an address directly and do not click to it. The page
  segment is spelled in the route table, the path builders and the pathname
  reader, and a click goes through the builders, so it still works when one of
  the three is out of step.
- CI keeps the HTML report of a failed run as a build artifact. A test gets one
  retry there and none locally.
