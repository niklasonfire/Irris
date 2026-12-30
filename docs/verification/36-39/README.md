# Opening the Immich editor · #36–39

[ADR 0002](../../adr/0002-editor-opening.md) links to the approved study.
The [layout rules](../../editor-layout.md) describe the space reserved for
the editor controls.

## Android 16 checks

Install the locally signed ARM64 Preview 35, sign in to a local Immich
fixture and update in place to Preview 39. Check the same package name,
signing certificate, Android UID and data directory. After a cold start,
the fixture account and photo should still appear without signing in.

The emulator uses a 720 × 1560 display at 320 dpi. Screenshots below
are shown at half resolution. The fixture pauses the original response
after 247,462 of 537,960 bytes. The app calculates the percentage.

| Progress only | Focus | Pixel islands |
| --- | --- | --- |
| ![Clear photo and progress strip](progress.png) | ![Blurred preview and progress bar](focus.png) | ![Mosaic with clear regions and ring](islands.png) |

1. Start without a preference. Open Tools, dismiss it with Android Back,
   select Exposure, then use the header arrow to cancel. Check that the
   viewer shows the same photo. Repeat the selection and cancellation
   with Focus and Progress only. Restart the app and check that Progress
   only remains selected.
2. Select Pixel islands. Advance from 12% to 46% to 82%. Choose Exposure
   from Tools and swipe across the image before the original is ready.
   Hold the metadata response after the download finishes. The mosaic
   clears and the adjustment stays locked until the first editable frame.
   Check for 0.00 EV. Repeat the swipe and check for a changed value.
3. Cancel the change and reopen the same photo. Verify that only metadata
   is requested for preparation. Search for `Expo` with the Android keyboard
   open. Check that the field, its text and the Exposure result stay visible
   through the first editable frame.

| Preparing | First swipe after release | Search with the keyboard open |
| --- | --- | --- |
| ![Clear preview with Exposure locked](preparing.png) | ![Exposure changed after the first frame](adjusted.png) | ![Search result above the keyboard](search.png) |

With the emulator set to 1560 × 720, the software keyboard leaves just
97 dp below the status bar. The picker puts the icon beside the tool name
so the first match can be read and tapped without scrolling.

![Exposure search with the landscape keyboard](keyboard.png)

## Browser checks

Compare the same square photo in the German UI at 360 × 780 and at
320 × 640 and 760 × 360 with 125% type. The photo fits into the editor
once, then keeps its bounds through tool selection, preparation and the
first editable frame. In landscape the tool search occupies the side panel.

![Tool search beside the image in landscape](landscape.png)

- [Viewer tests](../../../tests/browser/immichViewer.cjs) delay the download
  and preparation independently, cancel, retry and open from cache. They
  also exercise stack choice and transfers with no known size.
- [Tool tests](../../../tests/browser/editorSelection.cjs) keep a search
  or selected tool open across those transitions. They check the first
  confirmed edit after trying to change a locked value.
- [Loading image tests](../../../tests/browser/loadingImage.cjs) compare
  colour and monochrome photos, restart with saved preferences and check
  progress, cancellation and reduced motion.

## Credits

“Bluebells Suspended In Time” by mendhak, from Ubuntu Wallpapers. The
crop, effects and images of the photograph are shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
