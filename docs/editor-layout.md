# Mobile editor layout

The editor gives the photo, the active control and the action bar separate
space. At 375 × 760 CSS pixels the previous shared 160 px viewport contained
332 px of Color Grading controls. The wheel opened out of view. Curves needed
284 px and clipped the graph. A user trying to drag an instrument first had
to find somewhere else to scroll.

## Reference and scope

On 30 December 2026 [APKMirror](https://www.apkmirror.com/apk/google-inc/snapseed/)
and [APKPure](https://apkpure.net/snapseed/com.niksoftware.snapseed/versions)
listed Snapseed 4.2.6.1046503647 as the newest Android release. The ARM64
package from APKPure identified itself as `com.niksoftware.snapseed`, version
code `1913877`. The archive SHA-256 matched the download listing.
`apksigner verify` passed on the base APK and both splits. All three
reported the same signer.

The [Android reverse engineering skill](https://github.com/SimoneAvogadro/android-reverse-engineering-skill/tree/b26078b80b953061739e1edecca1fc3a1d7f00dc)
identified a native Android app. The layout review used Android resources
and readable state descriptions from JADX 1.5.7. JADX reported 302 errors,
so the results are partial. An offline Android 16 emulator with ARM
translation ran the same Snapseed package at 384 × 800 dp with a local JPEG.
This made it possible to check the tool picker, swipe directions and control
placement directly. The percentages and breakpoints below are Irris choices.

## Observations and Irris decisions

| Evidence in Snapseed | Rule for Irris |
| --- | --- |
| `EditBottomPanelState` distinguishes Looks, Tools, grouped and full lists, favorites and landscape orientation. The open toolbox showed a reduced photo above search, categories and a four-column grid. | Show the first four available tools in the saved order as shortcuts. In portrait, open the search and grid over the lower 60% of the editor. Keep the fitted photo in place. See [ADR 0003](adr/0003-editor-tool-drawer.md). |
| `FilterBottomPanelState` tracks selectors, tool buttons, apply, cancel, parameter name, value and a compact slider separately. | Keep Cancel and Confirm at opposite ends of a fixed bar. Put the active value and ruler outside the scrolling options. Keep the tool mounted when its options close. |
| Color Grade showed a complete wheel above the ruler. Curves placed a large graph over the photo and channel choices below. | Fit the entire wheel or curve into its own touch surface, keeping the photo clear. Place fine adjustments beside it and mode controls in the bar. Keep brush size, feather and undo available while drawing. |
| Gesture resources describe directional adjustments. [Snapseed help](https://support.google.com/snapseed/answer/6155517?hl=de) covers comparing the original and navigating a zoomed photo. | Preserve swipe, pinch and hold gestures. Allow panning on each axis only when the zoomed photo exceeds the available space. |
| Resources include a 48 dp edit button and separate preview insets. | Preserve Irris's 48 CSS pixel touch targets and system insets. In landscape, move extra options beside the photo. |

## Centre the photo in the available space

The local and Immich viewers centre the fitted photo between the header
and visible actions, after system insets. Choosing Edit immediately fits
the preview to the editor, including during an Immich download. See
[ADR 0002](adr/0002-editor-opening.md) for the approved loading modes.
Pinning an original keeps the viewer frame. From
editor startup through tool changes, reserve 22% of viewport height for
portrait controls, clamped to 160–208 CSS pixels. In landscape, reserve
56 px and leave room for the side panel. Centre the photo vertically above
the controls and horizontally up to the panel edge. Use the same bounds
when comparing the original and when resetting zoom.

Swiping can start in empty space around the photo, on its title or in
unused tool space. Buttons, the bottom bar, scrollable panels, the ruler
and drawing surfaces keep their own interactions.

An options list may use the empty space below a fitted photo, leaving a
12 px gap. Changes to tool content never resize the image area. Rotation,
changes to the image aspect ratio, and a switch to an uncropped source
can require a new fit. On short landscape screens the tool picker uses
the reserved side panel so the fitted photo stays visible during search.
On Android, the keyboard inset lifts just the picker. Subtract the system
navigation padding already applied by the activity. See the [editor opening
checks](verification/36-39/README.md) for the loaded and loading states.

## Regression checks

Run `npm run dev` and `node --test tests/browser/editor.cjs` with Playwright
and Chromium available. The suite uses real editor components and simulates
Android IPC. It checks visibility before any scrolling, drags the wheel and
curve, scrolls options independently, draws and undoes a stroke, and verifies
navigation insets, zoom, search and saved tool order.

The Android 16 emulator check used a test-signed ARM64 build. It covered
importing a JPEG, moving and applying a curve point, typing in search,
dragging the color wheel, rotating the screen, using system Back and
confirming an exposure adjustment at 320 × 480 dp. After updating the
test build, the saved edit appeared in the picker preview. Search with
the soft keyboard, brush undo and the native feather selector also worked.
Touch accuracy on a physical ARM64 device remains unverified.
