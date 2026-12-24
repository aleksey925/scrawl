# 28. The phone's controls float at the bottom, and its menus are sheets

Status: accepted.

## Context

On a phone the bar at the bottom was five cells: Notes, Search, the action,
Recent and Profile. The action was Edit on a note and New in a list, so one
cell changed its meaning from screen to screen. A note kept its menu in the bar
on top, out of the thumb's reach, and Outline and Find in note sat deep in that
menu. Profile was a menu, though it holds the account, the spaces, the theme
and the offline copy. Recent was a tab, though the search screen opens on the
same list. Menus opened beside their button, so a menu from the bar on top hung
far from the thumb, and the find bar of a note stood at the top of the screen.

## Decision

- Primary actions live at the bottom, under the thumb. The top of a screen
  keeps what is read and seldom tapped: the way back, the title, the sync
  status, and Save in the editor.
- A floating bar is at the bottom of every screen but the editor, and its
  buttons change by screen:
  - in a list and on every screen with no bar of its own it is one row of three
    controls, each 52px high and 10px apart: a round profile button with the
    initial of the person signed in, a search button drawn as a field, and a
    round New button. Only the search grows with the width. The row ends 28px
    from the sides of the screen and stops growing at 420px, and on a wider
    screen it stays at the right edge, under the right thumb, with nothing to
    its left that takes a tap. Without the right to write there is no New, and
    the search takes its place;
  - on a note it is the note's actions, icons only: Outline, Find in note,
    Edit, History and the menu; on any other file Run, Edit, History, Download
    and the menu, each where it applies. History and a file's Download are only
    in the bar on either platform; a note's export formats stay in its menu.
    This bar hugs its icons in the middle of the screen, as a bar as wide as
    the screen looked too big for three or four icons. From the `xs` breakpoint
    up it stands at the right edge instead, as the 420px bar of a list does
    there, so the bar does not jump across the screen between a list and a
    note.
- The bar holds no field. The search in the bar is a button drawn as a field,
  which opens the search; the field itself and Find in note are light cards
  over the keyboard, and the bar is hidden while one is open.
- The segmented controls and chips of a phone are fully rounded, with the
  picked segment a raised fill on a tinted track, so a phone speaks one pill
  shape.
- Every menu on a phone is a sheet from the bottom in the grouped style of iOS:
  a grabber, a title with a close button, groups of rows, and a destructive row
  in a group of its own. A sheet is dragged down by a finger to close it, as a
  sheet of iOS is, and the grabber is the sign of it. New opens a sheet of two
  big tiles, New folder at the left and New note at the right, under the right
  thumb. A long press on a row opens the same sheet as its `⋯`.
- With no network and the copy on the device, New stays in its place but is
  blocked: drawn faint, it shows a toast that creating needs the server instead
  of its sheet, and an open sheet closes when the network goes. So the search
  keeps its width, and the person learns why nothing can be made.
- Recent is not a place of the bar: the search opens on the recent notes, with
  Clear in their header, and `/recent` stays an address with a way back to the
  root. With no network the search stays and shows only those notes.
- Profile is a sheet over the screen, opened by the profile button: the
  account, the spaces, the theme, the offline copy and the sync details.
  `/profile` opens the root with that sheet on a phone. The sync control at the
  top right, with its popover, is on every screen.
- Lists use the grouped style of iOS: a gray page and one white card per list,
  rows split by a line that starts at the text. A note, a file and the editor
  stay on the plain page ground.
- Back is at the top left of every screen, with the swipe back, and is not
  repeated in the bar at the bottom.
- Nothing is translucent or blurred: the bars and sheets are drawn solid, as
  iOS draws them with Reduce Transparency on. Under the bottom bar of a list
  the page fades into its ground through a solid gradient, as the scroll edge
  of iOS 26 does: it blurs nothing, so the text behind never shows through a
  bar. A note and a file have no fade under their capsule: tried there, it only
  hid the lines near the capsule, which stands out on the text by itself.
- The colors are tokens of the theme files: the sheet ground and its groups,
  and the capsule's fill, line and shadow, which every control of the bars
  takes. New is the one exception: it is filled with the accent, as iOS 26
  fills the one primary action of a toolbar.

## Rejected options

- A centered tab bar of three places, Notes, Search and Profile, with a round
  New button floating above it at the right (tried, the decision before this
  one): the tab bar worked well by itself, but it did not go with the button.
  With the bar narrower than the screen, the two looked bad together: the
  button hung apart from the bar, on a line of its own.
- That tab bar stretched to the full width of the screen: its outer tabs went
  too far from the thumb to reach comfortably.
- The new bar stretched without a limit on a wide screen: its controls ended up
  far apart, so it stops at 420px and stays at the right edge.
- On a tablet the 420px bar of a list in the middle, on the axis of the note's
  capsule (tried): it also kept the two bars together, but the search and New
  left the right thumb, so the note's capsule moved to the right edge instead.
- New hidden with no network: the search field would change its width each time
  the network came and went, and nothing said why the button was gone.
- A drawer with the tree and one row of icons on top (tried): nine controls and
  the crumbs shared the row, the crumbs got 25px, wrapped and fell over the
  note, and every control was out of the thumb's reach.
- A flat bar of five tabs, Notes, Search, Recent, New and Profile, with a round
  Edit button above it on a note (tried): the button covered the text under it,
  and New is not a place: a tab bar of Apple's guidelines moves between places
  and does not act.
- A flat bar of five cells with Edit or New in the middle cell (tried): the
  cell changed meaning with the screen, and a note's other actions stayed out
  of reach at the top.
- That flat bar with the action at the right end behind a line, or before
  Profile: the thumb reaches the middle of the bar more easily, and the line
  looked like a fifth tab cut off; before Profile two buttons that open
  something stood side by side, and a tap meant for one hit the other.
- New beside the tab bar (tried): the button stole the bar's line and pushed it
  left of center.
- The note's actions in the tab bar beside the tabs: five or six icons with
  labels did not fit, and the tabs are not needed on a note, which is left by
  the way back.
- Search and find inside the capsule: a field in a bar of buttons squeezed
  both, and the keyboard covered the capsule.
- Menus beside their button (tried): drawn from the bottom they sit next to the
  capsule's buttons. The `⋯` of a row in a list is still far from its sheet,
  and the sheet was kept for one menu style everywhere.
- A card menu for New (tried): two short items left a small card far from the
  thumb.
- That card with an arrow to the button: the arrow added nothing a phone's own
  menus draw.
- New's two tiles laid over the bar under a light scrim, with no sheet (tried):
  awkward to use, as there was no sheet to swipe away and no clear way to
  change one's mind. A tap beside the tiles or Escape closed them, and nothing
  on the screen said so.
- New's sheet with two buttons as wide as the sheet, one under the other
  (tried): they looked worse than the tiles. The buttons work well in the rest
  of the app, but what opens on New takes the form that suits it and not the
  one button used everywhere.
- The bar swapped for a toolbar of New folder, New note and Cancel: the tabs
  vanished under the finger and the screen changed more than the action needed.
- The sync control as a link to Profile, with no popover: the status at the top
  right is read at a glance on any screen, and its popover keeps the details
  one tap away without leaving the page.
- The current tab in the dark color of text (tried): heavy on a white page, and
  it still did not stand out.
- The current tab drawn only in the accent with nothing around it (tried): it
  did not match the pill of the segmented controls.
- An underline under the current tab: the mark of a web page's tabs, not of a
  phone's bar.
- Hiding the capsule on a scroll down: it read as the toolbar of a browser.
- A translucent, blurred capsule, the Liquid Glass look of iOS 26: the text
  under it showed through and the contrast changed with the page.
