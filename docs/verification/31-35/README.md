# Immich actions and gestures · #31–35

The [approved Kombi layout](../../adr/0001-immich-photo-actions.md) now
has all five actions. The [viewer and editor](../../editor-layout.md)
fit the photo between their respective controls. The viewer no longer
reserves room for the editor's tools as in [#30](../30/README.md).

| Viewer with gestures | Viewer with three buttons | Review |
| --- | --- | --- |
| ![Gesture navigation](viewer.png) | ![Three-button navigation](buttons.png) | ![Review and filmstrip](review.png) |

| Multiple selection | Confirmation | Editor |
| --- | --- | --- |
| ![Two photos selected](selection.png) | ![Names of both affected files](trash.png) | ![Highlights after a swipe outside the image](lightup.png) |

## Android 16 checks

These are captures of the locally signed ARM64 Preview 35 on an emulator
at 640 × 1280 pixels, 320 dpi and 125% font scale. The fixture supplied
three photos with identical pixels and different identities. Only the
preview was connected to this local test server. The regular app remained
installed under a separate Android UID.

Coordinates are physical pixels from the top. The first free row below
the header is 160. The row with the rating, album and Review button starts
104 pixels before the five actions. Both navigation modes leave 32 pixels
above and below the fitted photo.

| Navigation | Photo rows, inclusive | Context starts | Action bar starts | System navigation starts |
| --- | --- | --- | --- | --- |
| Gestures | 192–983 | 1016 | 1120 | 1232 |
| Three buttons | 192–935 | 968 | 1072 | 1184 |

1. Swipe left at y = 175, between the header and the photo. The file
   changes from Irris.jpg to Wege.jpg. Swipe right there to return.
2. Open Review. Check that the filmstrip, auto-advance and stars remain
   above the bar. The middle action is still Edit.
3. With three-button navigation, open Edit and Exposure. Swipe up from
   (280, 780), below the photo. The active adjustment changes to Highlights.
   Swipe down from (380, 925), in the gap between the name and value.
   The adjustment changes to Contrast. Cancel and return to Photos.
4. Select the first and third photos. Open More and choose Move to trash.
   Confirm that the prompt lists Irris.jpg and Spitze.jpg and excludes
   Wege.jpg. The prompt explains that device copies and other versions
   are kept.

A separate run of the integrated build checked the update from Preview 30,
rating with automatic advance, undo on the original asset, adding a photo
to an album, moving it to the trash without force and restoring it. These
checks used synthetic data. They do not cover a physical device or a live
Immich instance.

## Short landscape screens

At 800 × 360 CSS pixels in Chromium, the filmstrip shares a row with
the review controls so that it stays available. The viewer tests also
cover a width of 580 CSS pixels in landscape.

![Review in German with a horizontal filmstrip](landscape.png)
