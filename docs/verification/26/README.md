# Bottom bar on Android · #26

The gallery and editor used to reserve 65 and 73 CSS pixels respectively. The native window below the WebView also used a different gray from the bar. Compare each original editor screenshot with the four screens to its right. Open the PNGs at full size to inspect the system area.

| Display and navigation | Editor before | Gallery | Viewer | Editor | Exposure |
| --- | --- | --- | --- | --- | --- |
| 720 × 1560<br>gestures | ![Original editor](before-720x1560-gestural-editor.png) | ![Gallery](720x1560-gestural-gallery.png) | ![Viewer](720x1560-gestural-viewer.png) | ![Editor](720x1560-gestural-editor.png) | ![Exposure](720x1560-gestural-exposure.png) |
| 720 × 1560<br>three buttons | ![Original editor](before-720x1560-threebutton-editor.png) | ![Gallery](720x1560-threebutton-gallery.png) | ![Viewer](720x1560-threebutton-viewer.png) | ![Editor](720x1560-threebutton-editor.png) | ![Exposure](720x1560-threebutton-exposure.png) |
| 848 × 1640<br>gestures | ![Original editor](before-848x1640-gestural-editor.png) | ![Gallery](848x1640-gestural-gallery.png) | ![Viewer](848x1640-gestural-viewer.png) | ![Editor](848x1640-gestural-editor.png) | ![Exposure](848x1640-gestural-exposure.png) |
| 848 × 1640<br>three buttons | ![Original editor](before-848x1640-threebutton-editor.png) | ![Gallery](848x1640-threebutton-gallery.png) | ![Viewer](848x1640-threebutton-viewer.png) | ![Editor](848x1640-threebutton-editor.png) | ![Exposure](848x1640-threebutton-exposure.png) |

## Measurements

All 16 new captures show a 56 CSS pixel bar ending at the bottom of the WebView. The table gives physical pixel coordinates from the top of each screenshot. The app controls stop where Android navigation starts. At x = 4, every pixel from just below the divider to the last row is `#1c1c1c`. Previously, the system area was `#181818` with gestures and `#e8e8e8` with three buttons.

| Display | Navigation | Bar starts at y | System navigation starts at y | System area height |
| --- | --- | ---: | ---: | ---: |
| 720 × 1560 | Gestures | 1400 | 1512 | 48 |
| 720 × 1560 | Three buttons | 1352 | 1464 | 96 |
| 848 × 1640 | Gestures | 1480 | 1592 | 48 |
| 848 × 1640 | Three buttons | 1432 | 1544 | 96 |

## How to repeat

Use an Android 16 emulator with WebView 133 at 2 physical pixels per CSS pixel. Switch system navigation in Android settings and set the display size with `adb shell wm size` for each row. Keep the same portrait orientation, font scale and local photo throughout. Open Photos, select the image, tap Edit Image, Tools and Exposure, then cancel and close back to Photos. Check the bar against the system navigation at each step. The local storage notice belongs above the viewer buttons.

These screenshots use the Irris Android debug host and a local production frontend with simulated Android commands and a synthetic photo. The gallery shows the thumbnail placeholder during loading. Android draws the system bars. The test covers layout on an emulator. It does not exercise a physical device or RAW processing.

With Vite running, run `node --test tests/browser/editor.cjs` with Playwright and Chromium available. The round trip checks navigation bounds and button centers at 320 × 640 with 125% text, 360 × 780 and 424 × 820, using bottom insets of 24, 0 and 48 CSS pixels respectively.
