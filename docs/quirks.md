# Quirks

Facts about the systems scrawl runs on that no spec says and that were found by
hitting them. A fact a rule in the docs depends on links to that rule, and the
others name the place that works around them. A rule cites a fact in a few
words; the fact itself is written here.

## iOS and Safari

- A long press sends no `contextmenu`, so a row times the press itself.
  [Sidebar](ui/sidebar.md)
- Safari on an iPhone blurred the run screen's bar of an HTML app while the bar
  sat in the page's flow; the topbar of the other screens, fixed to the top,
  never showed it. The fixed bar is the fix; not yet checked on a real iPhone
  here. [Phone](ui/phone.md)
- A field whose text is under 16px zooms the page when it takes the focus and
  never zooms back. [Touch](ui/touch.md)
- `:active` is drawn only when the document has a `touchstart` listener.
  [Touch](ui/touch.md)
- The keyboard opens only for a focus made while a tap is handled, so a field
  that takes the focus a frame later shows focused with no keyboard. Not yet
  checked on a real iPhone here. [Touch](ui/touch.md)
- `select()` is ignored on the hidden `readonly` textarea a copy uses, so the
  text is also picked with `setSelectionRange`. [Frontend](design/frontend.md)
- Safari draws the page gone back to under its own swipe back, and a tab of
  Safari has that swipe; an app from the home screen has none.
  [Phone](ui/phone.md)
- With the bars of mobile Safari out, a picture capped in `vh` and its caption
  stood taller than the dialog. [Pages](ui/pages.md)
- iOS locks no axis in a box that scrolls both ways, so a swipe up drifts
  sideways with the finger. A box that scrolls one way inside a box that
  scrolls the other gives each swipe to one of them. [Editor](ui/editor.md),
  [History](design/history.md)
- iOS 27 runs JavaScript and WebAssembly with no JIT on a page that is not a
  secure context, such as `http://` to a LAN address: Enhanced Security, by
  design ([WebKit bug 324968](https://bugs.webkit.org/show_bug.cgi?id=324968)).
  A note with C4 PlantUML diagrams, opened that way from a computer on the same
  network, froze the app for many seconds, and ran smoothly over `https://` or
  with the feature flag `Enable EnhancedSecurity Heuristics` off. Speed on a
  phone is measured over `https://` or with that flag off.
- A `touchmove` listener on the document with `passive: false` makes a scroll
  wait for the main thread. The app from the home screen has one for its swipe
  back (`useSwipeBack` in `web/src/shell/useSwipeBack.ts`), so a long script
  stops its scrolling, while a tab of Safari, with no such listener, keeps
  scrolling and only lags. [Phone](ui/phone.md)
- When a box above the screen shrank, Safari on an iPhone kept the scroll
  offset, so the history's picked card went far above the screen. Chromium's
  scroll anchoring (`overflow-anchor`) held the card in place, so the browser
  suite turns it off to see the iPhone's case. [Pages](ui/pages.md)

## WebKit

- The `localStorage` of a frame whose origin is not the page's lives in memory
  only, even on a subdomain of the page's site: `canAccessResource` compares
  origins, and `localStorageArea` then takes the transient namespace. On an
  iPhone, in Safari and in an app from the home screen, an HTML app's choices
  in the frame were there after Back and Run, and gone once the app was closed;
  in Safari on a Mac they were gone after a reload of the page; in a tab of its
  own they stayed. In an app from the home screen a tab of its own is a browser
  view over the app, with reload and close.
  [HTML apps](design/html-apps.md#safari)

- A page just put in is painted once at rest before an animation takes it, so
  the start of a move is also held inline. [Phone](ui/phone.md)
- A long note is painted again on every move of a drag unless the dragged page
  is a layer of its own. [Phone](ui/phone.md)

## Phones and touch screens

- A tap latches `:hover` onto what it landed on until the next tap somewhere
  else. [Themes](design/themes.md)
- A phone's keyboard covers the bottom of the page without making it shorter,
  so a field fixed to the bottom sits under the keys. [Phone](ui/phone.md)
- In an app on the home screen of an iPhone the keyboard shrinks
  `window.innerHeight` to the visible height and pans the visible area to the
  bottom of the page, while `document.documentElement.clientHeight` keeps the
  page's height: `innerHeight` 459, `offsetTop` 414, `clientHeight` 873.
  [Phone](ui/phone.md)
- With the keyboard up, a scroll moves the visible area across the page, and an
  element fixed to the page moves with it. React renders a state set in a
  scroll listener after the frame is drawn, so the element is seen in the wrong
  place for a frame. [Phone](ui/phone.md)
- In an app on the home screen of iOS 27.2, the visible area is moved by the
  system while the page scrolls with the keyboard up, and the page hears of it
  frames later: an element moved from the scroll events, not by React, still
  stood up to 70px off in a third of the frames of a recording. When the page
  cannot scroll and a box sized to the visible area scrolls instead, it stood
  still in all but one of 456 frames. `interactive-widget=resizes-content` does
  not shrink the page there: `clientHeight` stays 873 with the visible
  height 459. [Phone](ui/phone.md)
- In December 2026, in an app on the home screen of an iPhone typed on with
  Gboard, the window and the page both shrank to the visible height with the
  keyboard, unlike the keyboard measured above. A check that compares the
  visible area with the page missed the keyboard, and the search card stood
  34px over the visible area, the room of the home indicator. Worked out from a
  screenshot, not measured on the phone. [Phone](ui/phone.md)
- With the keyboard up, a scrolling box as tall as the page runs under the
  keys, and a drag in it moves either the box or the visible area across the
  page. [Editor](ui/editor.md)
- The click a browser sends after a touch end lands on what is under the finger
  by then, so when the touch end closed a menu, the click goes to what the menu
  covered. [Editor](ui/editor.md)
- A touch's moves and its end go to the element it started on, even after that
  element is removed from the page, and then no longer reach the document.
  [Phone](ui/phone.md)
- A finger that only starts a scroll sends `pointerdown` too, so only the
  `click` after it tells a tap. [Touch](ui/touch.md)
- After a tap on a button in a row, Chromium at times keeps the row `:active`
  without the button while the sheet the button opened comes in, often enough
  to draw the row's pressed tone. A real iPhone has not been checked here.
  [Touch](ui/touch.md)
- A tap on text that takes no focus may leave a field focused, with no blur.
  Chromium blurs the field there; a real iPhone has not been checked here yet.
  [Touch](ui/touch.md)

## Browsers

- Not every browser passes a dialog's custom properties on to its `::backdrop`;
  where it does not, the backdrop reads none of them. [Pages](ui/pages.md)
- A plain http page that is not localhost has no clipboard api.
  [Frontend](design/frontend.md)
- A page cannot read a drag's data during `dragover`. [Entries](ui/entries.md)
- Safari sends the Enter that ends the composition of an input method with
  `isComposing` false and `keyCode` 229. [Entries](ui/entries.md)
- When the window loses the focus, to another app or tab, the focused field
  gets a blur, but `document.activeElement` is still that field and
  `document.hasFocus()` is false; on return the field gets the focus back. A
  blur inside the page leaves `activeElement` on the body. Checked in Chromium,
  not yet in Safari or on a phone. [Entries](ui/entries.md)
- A field the browser filled in, a saved password say, gets the browser's own
  background with `!important`: yellow in Safari, blue in Chromium. Only an
  inset shadow over it and a long delay on `background-color` keep the field's
  own color. [Look](ui/look.md)
- The tooltip of a `title` opens only after a long pause, longer in Safari, and
  a page cannot set the pause. Mantine's tooltip opens on a disabled button in
  Chromium; Safari is not checked yet. [Look](ui/look.md)
- A scroll event says an element moved, never who moved it, and the echo of a
  programmatic scroll arrives a frame later.
  [Editor position](design/editor-position.md)
- Chromium keeps a failed `import()` of a module for the life of the page:
  importing it again fails at once and sends no request.
  [Frontend](design/frontend.md)
- Vite asks for a stylesheet a dynamic import needs once per page: when it
  failed, the next import of the same chunk loads the script without it, and an
  import made while it is still on its way does not wait for it. And
  `vite:preloadError` carries only the error, not the import it came from.
  [Frontend](design/frontend.md)
- `overflow-x: hidden` makes an element a scroll container, and every sticky
  bar inside it stops sticking; `clip` does not. [Phone](ui/phone.md)
- A fixed element inside a scaled element is placed in that element.
  [Touch](ui/touch.md)
- The pictures of a View Transition are drawn in the top layer, above every
  fixed bar of the page, and the page is not drawn again until the promise of
  its update settles. [ADR 32](adr/0032-swipe-back-on-a-phone.md)
- A word joiner (U+2060) keeps a letter with the next letter, but Chromium and
  WebKit still break a line between it and an inline box, an icon say, unless
  the joiner and the box share a `white-space: nowrap` element.
  [Pages](ui/pages.md)
- A table that scrolls by itself is only as wide as its text.
  [Look](ui/look.md)
- A table column reads a percentage inside `clamp()` as `auto`, so the name
  column of a folder's table is sized in `cqw`.
- A regular expression in javascript cannot be stopped from inside, only the
  worker it runs in. [Search](design/search.md)
- `document.currentScript` is set only while the script runs.
  [Site](design/site.md)
- A live region put in together with its text is not reliably read out, a
  tooltip on an `<svg>` never opens on keyboard focus, and an `aria-label` on
  an element with no role is not reliably read.
  [Remote sync](design/remote-sync.md#sync-state)
- On a Mac, Option+C types `ç`, so a shortcut with Alt is matched on `code`.
  [Frontend](design/frontend.md)
- Chromium keeps an unregistered service worker while a page it controls is
  open, and a `register()` of the same script from that page brings it back
  with no install, so the caches deleted with it stay empty.
  [Offline copy](design/offline.md#on-and-off)
- HTML apps, checked in Chromium 153, the one Playwright drives; Firefox only
  for a frame over plain http, and Safari only for the storage of a frame,
  under WebKit above. [HTML apps](design/html-apps.md)
  - A frame from `http://172.30.0.2` to `http://app-<id>.apps.home.lan`, in
    Chromium and Firefox: its enter request carried no `Sec-Fetch-Site` or
    `Sec-Fetch-Dest`, and the `Lax` cookie it set was dropped as cross-site,
    which Firefox says in its console. In a tab of its own the same cookie was
    kept. [HTML apps](design/html-apps.md#plain-http-on-a-network)
  - A page at `127.0.0.1` opens `app-<id>.localhost` and
    `app-<id>.scrawl.localhost`: Chromium sends every `*.localhost` name to the
    loopback itself.
  - A frame from `127.0.0.1` to `app-<id>.localhost` is cross-site. The cookie
    `SameSite=None; Secure; Partitioned` the frame's page sets over plain http
    is kept and sent on the frame's own requests, and the app's `localStorage`
    keeps across a reload of the page around the frame.
  - In that cross-site frame a service worker of the frame's origin, with
    `Service-Worker-Allowed: /` and the scope `/`, registers and controls the
    frame, but its own fetches carry no cookie of the origin, the partitioned
    one: every request of the worker got a 401. In a same-site frame, from
    `scrawl.localhost` to `app-<id>.scrawl.localhost`, its fetches carry the
    `Lax` cookie. So scrawl keeps an app offline only in a same-site frame.
    [HTML apps](design/html-apps.md#offline)
  - A worker of the app that waits behind another one becomes active once the
    last page of the app is closed, a frame included: a second run from the
    same tab closes the frame first, so only a run in a second tab finds it
    still waiting.

## Firefox and Chromium from disk

- A page opened from disk has the origin `null` in Firefox.
  [Site](design/site.md)
- Between pages opened from disk Firefox shares only the cookie and Chromium
  only the storage. [Site](design/site.md)
- A page opened from disk can load no module, fetch nothing and put no other
  file in the address bar. [Site](design/site.md)

## Printing

- `beforeprint` leaves no time for a redraw. [Command line](design/cli.md)
- Safari cannot repeat a block's padding on every printed page.
  [Command line](design/cli.md)
- With no page margin set on the body alone, Firefox gave the margins back from
  the third printed page. [Command line](design/cli.md)

## React, mantine and the editor

- Codemirror keeps a cursor clear of its line numbers by their own width,
  counted from the edge of its scroller. The left padding of the scroller, left
  of the numbers, is not counted, so a line scrolled back toward its start
  stopped a few pixels short and kept its first letters under them. Hidden
  numbers have a box of zero, and codemirror takes no margin below zero.
  [Editor](ui/editor.md)
- React hands a press inside a portal up to the component the portal belongs
  to. [Sidebar](ui/sidebar.md)
- When a menu item puts a field on the page, mantine's menu gives the focus
  back to its button a tick after the field took it, unless the menu is told
  not to (`returnFocus`) in the same render that closes it.
  [Frontend](design/frontend.md)
- Mantine's runtime css variables sit under its own attribute and outrank a
  theme's, so the app runs it with `withCssVariables={false}`.
  [Themes](design/themes.md)
- A mantine modal or drawer draws its title as a sticky header above the body,
  with its own ground, and the body has no top padding under a title, so the
  part of a focus ring outside the first field or button is painted over. The
  header is at least 60px tall, and its padding is `--mb-padding`, which
  mantine sets on the dialog from its `padding`, or `--mantine-spacing-md` when
  that is not set. [Look](ui/look.md)
- Mantine writes a modal's transition inline, which outranks the stylesheet.
  [Pages](ui/pages.md)
- While a mantine modal is open, its scroll lock (`react-remove-scroll`) gives
  the body `position: relative !important`, so a rule that fixes the body needs
  `!important` and a stronger selector. [Phone](ui/phone.md)
- React writes an inline style again only when its value changes, so mantine
  sets a drawer's `transition-property` once. A `transition` set on it by hand
  replaced that for good, and the drawer then left, and came in, in one frame.
  [Frontend](design/frontend.md)
- A mantine drawer mounted already open shows at once, with no slide: its
  transition starts only when `opened` changes. Its portal draws the content
  only after its own layout effect, so `opened` set in a layout effect of the
  same render reaches content that mounts open. [Frontend](design/frontend.md)
- Mantine's `setColorScheme` turns every transition off for a moment with
  `* { transition: none !important }`, so the theme picker's indicator jumped
  while every other choice slid. [Look](ui/look.md)
- A hidden mantine rail is only moved out of sight, and its rows still answer
  the tab key. [Sidebar](ui/sidebar.md)
- A mantine menu's outside tap closes it on `touchstart`, and the click goes on
  to the row underneath. [Touch](ui/touch.md)
- Mantine writes lengths as `calc(3rem * 1)`, which no parse of the string
  reads, so the topbar height is measured on a hidden probe.
- A `Menu` or `Popover` unmounts its dropdown as it closes, so what must
  outlive the menu lives with its trigger or in a provider above it: the
  export's print waits for formulas after the menu is gone, and the reset
  dialog opens from the sync popover.
- `PopupMenu` uses `floatingStrategy="fixed"`: a menu placed in the page moved
  the page, because the focus it takes on opening scrolled to where it stood
  before it was placed.
- codemirror marks every `Escape` in its text as handled, `defaultPrevented` on
  the document, as it turns on its own mode where Tab moves the focus, and
  binds `Mod-Enter` to a new line. A key of the app over the text listens in
  the capture phase, before it. [editor](ui/editor.md)
- react-codemirror sets the whole editor up again whenever `basicSetup`,
  `extensions`, `theme`, `onChange` or `onUpdate` is a new object, so each of
  them is made once, outside the render, or memoized.
- react-codemirror wraps the editor in a div with `display: block` and no
  height, so the stylesheet makes that div a flex child, or the editor grows to
  the whole document and nothing scrolls.
- The markdown parser of codemirror, which the editor reads a note with, and
  goldmark, which renders the page, read some rare markup differently: a `$$`
  math block, front matter, a footnote definition, `\\|` in a table row, and
  some lines where a table starts. [Editor](ui/editor.md)
- In codemirror the height of a line not drawn yet is an estimate, hundreds of
  pixels off in a wrapped note. [Editor position](design/editor-position.md)
- React Router asks a blocker once, as a navigation starts, not while the code
  of the next page loads, so a change made in that time passes the guard on
  leaving. [Editor](ui/editor.md)
- `EditorState.readOnly` of codemirror stops only what the person types, pastes
  or drops: a change the code dispatches still goes in, so each toolbar action,
  the contents, the formatter and a picture's upload first check that the state
  is not read-only. [Editor](ui/editor.md)
- `router.state.location` of React Router holds the path with the basename,
  `/s/<name>/doc/...`, while `useLocation` and every link of the app hold it
  without. [Phone](ui/phone.md)
- React Router calls a route's `lazy` before it sets `router.state.navigation`,
  so code that reads the navigation inside the call sees none and does not know
  the address the click was going to. [Frontend](design/frontend.md)
- A phone that puts a tab away and later drops it fires no `beforeunload`.
  [Editor](ui/editor.md)
- A paste that carries `text/plain` is never taken as a picture: Word and Excel
  put a picture on the clipboard beside the text.
- Rolldown names a chunk after its file, so the index of every codemirror
  language came out as `dist`, `dist2` and on. [Frontend](design/frontend.md)

## Mermaid, PlantUML and KaTeX

- Mermaid takes no nonce and measures its labels in a scratch svg under a
  `<style>` of its own. [ADR 7](adr/0007-csp-for-styles.md)
- Mermaid finds its scratch element by id, so every pass renders under fresh
  ids, or the svg already on the page answers for it, and a failed parse leaves
  that element on the body, where it is removed.
- Mermaid mixes colors as if they were opaque, so it gets opaque colors only.
- Mermaid's `useMaxWidth` writes `width="100%"` and the real width as an inline
  `max-width`. It is set per diagram type, so a type the config does not name,
  such as a mind map or a timeline, still comes with `100%`. Inside an
  inline-block frame such an svg is drawn 300px wide in Chromium and Firefox,
  so the reader puts the `max-width` number into `width` and drops the inline
  style.
- Mermaid writes its svg as HTML, not XML: a label is HTML in a
  `foreignObject`, and a `<br/>` in it comes out as an unclosed `<br>`, so the
  reader parses the svg as HTML; as XML it fails.
- In mermaid 12 `flowchart.htmlLabels` is the fallback of the global
  `htmlLabels` for every diagram type: edges, subgraph titles, notes and the
  labels of state, class and ER diagrams read it, but a plain node label reads
  only the global one. So `false` there gives a diagram two kinds of label.
  `class.htmlLabels` is read by nothing.
- PlantUML with Viz loaded but its wasm refused draws every Graphviz diagram as
  a crash picture. It falls back to Smetana only when `PLANTUML_VIZ` has no
  `instance`, so a failed start sets it to an empty object: left unset, a
  global `Viz` would answer.
- Viz is a UMD: in a bundle it lands on the module's exports, not on
  `globalThis`, and the engine finds it only through `PLANTUML_VIZ`.
- PlantUML takes a syntax error for a diagram: `renderToString` hands over a
  picture of the source with the line marked. `onError` is for the engine
  failing.
- With nothing set, PlantUML loads `!include <lib>`, emoji and themes as
  `<script>` tags relative to the page. Its loader is replaced by one that
  takes a plain file name of the library and nothing else.
- PlantUML writes the same ids into every diagram (`part1`, `msg1`), some twice
  in one, so each diagram's ids get a prefix of its own.
- PlantUML's `maxSvgSize`, 8192 by default, failed a sequence of 400 messages
  (11690px). It is checked after the layout and bounds no work, so it is off.
- PlantUML's dark mode paints `#1B1B1B` behind a Graphviz diagram and nothing
  behind a sequence one; that default backdrop is removed.
- A trackpad pinch reaches Chromium and Firefox as a wheel event with `ctrlKey`
  set, and Safari on a Mac as its own `gesturestart` and `gesturechange`, with
  no wheel at all. iOS Safari sends those as well as the touch pointers, so the
  viewer reads them only while no pointer is down.
- PlantUML's dark mode makes its text light and leaves the colors a diagram
  sets itself as they are, so a `box #EEF` came out light text on a light fill.
  `#name` at the start of a class member is a visibility, not a color.
- PlantUML's headless build refuses a source without `@startuml`, which the
  browser's takes, so the server adds the lines and counts an error's line
  back.
- The headless build registers no SVG driver for a raster image, and a sprite
  is one: without the driver `make plantuml` adds, every C4 person and cloud
  icon failed with `UnsupportedOperationException`.
- In javy's QuickJS a promise settles only once the script yields to the event
  loop, `console` has no `info`, and `setTimeout` does not exist. The engine
  needs all three.
- The `setTimeout` the server's engine is given runs a callback with no delay
  and drops one with a delay. That is safe: the engine's only delayed timer is
  its 60 second give-up while a library loads, and the server's loader answers
  before it returns.
- javy's QuickJS checks no stack depth in WebAssembly, and its stack is 1MB. A
  deeper recursion ends the engine with "out of bounds memory access", where V8
  throws a `RangeError`. PlantUML's regular expressions recurse once per
  character a repeated group matches, so a long text runs out: the SVG path of
  an emoji such as `<:smile:>`, or a label of some 3000 characters.
  `make plantuml` makes the engine read an emoji's shapes with a JavaScript
  regular expression; for the rest see [Server](design/server.md#plantuml).
- esbuild's syntax minification writes labels QuickJS refuses ("break/continue
  label not found"), so the server's engine is minified in names and space
  only.
- A wazero memory that grows by copying leaves the old one as garbage, and a
  WebAssembly memory never shrinks: a worker with tupadr3 loaded held 800MB.
  The capacity is reserved once, and a worker whose engine grew too large
  exits. A second engine in the same process took the worker from 115MB to
  1.1GB: Go clears the reserved 1GB when it reuses it, which touches every
  page. [Server](design/server.md#plantuml)
- Under `-race` wazero compiles PlantUML's engine in 3.4 seconds, ten times
  slower than without. [Formatter](design/formatter.md)
- PlantUML's engine drew the Bootstrap icon set in 85 seconds as the first
  diagram of a worker, and in 35 after a C4 diagram; a plain sequence first did
  not make it faster. [Formatter](design/formatter.md)
- A wazero memory is safe to read only on the goroutine that runs its module:
  read from another one while the engine grows it, its size is a data race. So
  the worker takes the size when the engine writes its answer, on the engine's
  own goroutine.
- KaTeX's stylesheet says `font-display: block`, so formulas are typeset only
  after its faces load, or they paint blank and the page moves.
- KaTeX empties the node before it builds, so on an error the source is put
  back.

## Git and git hosts

- `reset --keep` replaces an _ignored_ untracked file without a word.
  [ADR 11](adr/0011-how-a-reset-moves-the-copy.md)
- A trial merge runs a merge driver the repository config names, and a driver's
  name is looked up in the config first, where even `text` can be a command.
  [Remote sync](design/remote-sync.md#conflicts-and-reset)
- `git merge-file` reads no attribute and runs no merge driver, even one the
  config names for `*`. It exits with the number of conflicts, capped at 127,
  and above 127 on an error: 128 for a blob it cannot read, 129 for an option
  it does not know, such as `--object-id` before git 2.43, 255 for bytes that
  are no text. Checked with git 2.47.3. [History](design/history.md)
- A repository's config and its `.gitattributes` each name commands git runs
  during an ordinary commit: hooks, `core.fsmonitor`, filters. A diff driver
  and a textconv filter are commands it names too, run on diff and log.
  [History](design/history.md)
- Git will not descend into an excluded directory, and a `.gitignore` among the
  notes outranks anything scrawl writes. [History](design/history.md)
- `git add` given an ignored path exits with 1 and stages the rest. So does a
  path outside a sparse checkout, without `--sparse`, and a file it cannot read
  when the repository sets `add.ignoreErrors`. Otherwise every failure exits
  with 128, a path that matches nothing and a file it cannot read too. A path
  it already tracks is staged even when an ignore rule names it. Checked with
  git 2.47.3. [History](design/history.md)
- `git log --follow` on a directory lists every file under it, with no word
  that the path is no file. Checked with git 2.47.3.
  [History](design/history.md)
- A path stops resolving against an older revision once a rename sits in
  between. [History](design/history.md)
- A shallow clone breaks the log and the push.
  [Remote sync](design/remote-sync.md#startup)
- A push with no credential fails as "could not read Username, terminal prompts
  disabled". [Remote sync](design/remote-sync.md#sync-state)
- Git keeps no delta between two gzip files.
  [ADR 3](adr/0003-compressed-assets.md)
- The git endpoint of github.com takes only `Basic`, Bitbucket only `Bearer`,
  and a host answers a header it cannot parse with a bare `400`, half a minute
  into a clone. [Remote sync](design/remote-sync.md#credentials)
- GitHub documents a webhook delivery body of up to 25 MB.
  [Remote sync](design/remote-sync.md#webhook)
- A canceled git with an HTTP remote does not return until its remote helper
  ends: the helper holds git's stderr, and `exec` waits for that pipe. On a
  hung network the helper sits in its HTTP call. Checked with git 2.47.3: no
  return in 90 seconds without `WaitDelay`, 2 seconds after the cancel with it.
  [Remote sync](design/remote-sync.md#pushing)
- Git removes its lock files when it gets `SIGTERM`, and `SIGKILL` leaves them.
  Checked with git 2.47.3: `git add -A` of a 400 MB file takes 7 to 11 seconds;
  a `SIGTERM` during it left no `.git/index.lock`, a `SIGKILL` left it, and the
  next `git add` exited with 128, "Unable to create index.lock: File exists".
  [History](design/history.md#recording)
- A fetch or a push and a local commit can run at once: they write different
  refs, each behind its own lock file, and git only adds objects. Checked with
  git 2.47.3: 20 commits during a held push and a held fetch, no error, and
  `git fsck` clean. [Remote sync](design/remote-sync.md#locks)

## Linux, Go and wasm

- On Linux a bare chmod event also comes with a delete; inotify is not reliable
  on a bind mount or a network share, and its queue overflows without a word
  under an rsync. [Storage](design/storage.md#watching)
- `os.Root` follows no symlink when `O_CREATE|O_EXCL` are both set.
  [Storage](design/storage.md#writes)
- Without a sync of the file and its directory, a power cut left a renamed file
  with the right name and no content. [Storage](design/storage.md#writes)
- `/proc/<pid>/cmdline` is world readable.
  [Remote sync](design/remote-sync.md#credentials)
- `ServeMux` panics on a methodless pattern beside a catch-all that narrows
  another way. [Remote sync](design/remote-sync.md#webhook)
- `net/http` cancels a request's context on a closed connection only after the
  handler read the body to its end, because the background read starts then.
  [Server](design/server.md#lifecycle)
- wazero watches a context only when every branch of the compiled code checks
  it, which made a prettier run five times slower.
  [ADR 6](adr/0006-stopping-a-prettier-run.md)
