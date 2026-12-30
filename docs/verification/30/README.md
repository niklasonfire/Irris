# Immich viewer actions · #30

The [approved Kombi layout](../../adr/0001-immich-photo-actions.md) keeps
Favorite on the left, Edit in the centre and More on the right. More opens
the offline action above the current photo. Ratings and albums will fill
the remaining positions when those actions are available.

| Android navigation | Viewer | More | Editor | Feedback |
| --- | --- | --- | --- | --- |
| Gestures | ![Viewer](gesture-viewer.png) | ![Offline action](gesture-more.png) | ![Editor](gesture-editor.png) | ![Favorite with Undo](gesture-favorite.png) |
| Three buttons | ![Viewer](buttons-viewer.png) | ![Offline action](buttons-more.png) | ![Editor](buttons-editor.png) | ![Write denied](buttons-denied.png) |

## What was checked

These are captures of the locally signed ARM64 APK on an Android 16
emulator with a synthetic photo and a local Immich API fixture. The screen
was 640 × 1280 pixels at 320 dpi with Android font scale 1.25. At this
width of 320 CSS pixels, the action bar stayed 56 CSS pixels high in both
views. As in [#26](../26/README.md), the system navigation area starts
immediately below the bar. The photo kept the same vertical bounds when
entering the editor.

| Navigation | Photo rows in viewer and editor | Bar starts | Android navigation starts |
| --- | --- | --- | --- |
| Gestures | 192–767 | 1120 | 1232 |
| Three buttons | 192–719 | 1072 | 1184 |

All coordinates are physical pixels measured from the top of the screen.

1. Install the preview alongside Irris. Connect only the preview, restart
   both apps and check that only the preview restores the test account.
2. Mark the photo as a favorite, close it and reopen it. Remove the mark
   and tap Undo. The fixture recorded the three changes in order. Both
   the newer PATCH and the older PUT update paths were exercised.
3. Reject an update with HTTP 403. The heart keeps its confirmed state
   and Retry reads the server state again. With the server unavailable,
   [the cached photo opens with Favorite disabled](offline-viewer.png).
4. Open More, close it with Android Back and enter the editor. Repeat
   with both navigation modes and compare the rows above.

The browser tests in `tests/browser/immichViewer.cjs` and
`tests/browser/deviceAlbums.cjs` also cover German labels at 125%, touch
targets, gallery, album, search, stack versions and local photo matches.
