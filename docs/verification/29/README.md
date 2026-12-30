# Stable tool previews on Android · #29

## Layout decision

Changing the panel height to fit each tool made tall images shrink and reset the zoom. In the 360 × 780 browser check, a fitted portrait went from 360 × 480 in Exposure to 228 × 304 in Color Grading. Reserving the tallest panel everywhere would keep that smaller image even in Exposure. An overlay would hide part of a zoomed photo.

In portrait, the scrollable controls use 160 CSS pixels above Cancel and Confirm. That fits the parameter, ruler and one padded row, or the whole colour wheel after scrolling. Exposure leaves one row free with its options closed. Options toggles the extra controls inside the same space.

In landscape the ruler and value share one row. The additional controls scroll beside the photo, using 32% of the width up to 320 CSS pixels. A fitted photo stays centred where possible. Zoom uses the space opposite the panel. This leaves 144 CSS pixels of preview height in the short Android view below. A 160-pixel bottom panel would leave only 40.

The tool picker uses the same preview space. Crop & Transform needs the uncropped source so that previously excluded edges can be selected again. A new crop can therefore change the photo's aspect ratio within the same preview. Rotating the device changes the available space and refits the photo.

## Android comparison

For each row, open Exposure, confirm, open Color Grading, scroll to the wheel, cancel and reopen Exposure. Repeat after a two-finger pinch and pan in Exposure. Compare the sun, ridges and edges across each row. Tap a screenshot for full resolution.

| View | Exposure | Color Grading | Back to Exposure |
| --- | --- | --- | --- |
| Portrait, fit | ![Portrait fit](portrait-fit-light.png) | ![Portrait wheel](portrait-fit-grading.png) | ![Portrait return](portrait-fit-return.png) |
| Portrait, zoom and pan | ![Portrait zoom](portrait-zoom-light.png) | ![Portrait zoom with wheel](portrait-zoom-grading.png) | ![Portrait zoom on return](portrait-zoom-return.png) |
| Landscape, fit | ![Landscape fit](landscape-fit-light.png) | ![Landscape wheel](landscape-fit-grading.png) | ![Landscape return](landscape-fit-return.png) |
| Landscape, zoom and pan | ![Landscape zoom](landscape-zoom-light.png) | ![Landscape zoom with wheel](landscape-zoom-grading.png) | ![Landscape zoom on return](landscape-zoom-return.png) |

Android 16 emulator, WebView 133, gesture navigation, 720 × 1560 physical pixels. The Irris Android debug host ran a local production frontend with simulated Android commands and a synthetic mountain scene (840 × 1160 portrait, 1440 × 960 landscape). Android drew the system bars. This checks the WebView layout and gestures. Physical devices and native RAW rendering were outside this check.

Within each row the visible preview pixels matched exactly across all three PNGs. For a repeat comparison, extract the RGB pixels from the top left at (0, 160) in each screenshot, 720 × 920 pixels in portrait or 1060 × 288 pixels in landscape. The zoom was approximately 2.47× in portrait and 4× in landscape. The pan moved the photo 18 CSS pixels down in both orientations.
