# Tool order on Android · #28

In **Edit Image → Tools**, use the up/down arrows in the header to choose the order. The check mark saves it for all photos on this device. Closing or going back discards changes. Switching modes retains the custom list. **Reset to Default** followed by the check mark restores RapidRAW and clears the custom list.

## Desktop reference

The default follows the pinned RapidRAW source at `19c99d4` under `vendor/rapidraw/src`.

- The default desktop layout in `store/useUIStore.ts` puts Adjustments before Crop and Masks in `panelLayout.rightTop`. In `components/panel/right/ControlsPanel.tsx`, Auto Adjust precedes the sections.
- `utils/adjustments.ts` defines the default sections and tools. Mobile shows Exposure for Basic, then Curves, Color, Details and Effects. Vibrance and Black & White share the Color Presence position. The spatial controls follow Lens Blur, Relight and Fog in `components/adjustments/Effects.tsx`. Mobile keeps available tools even when desktop hides them by default.
- `components/panel/right/CropPanel.tsx` places straightening before guided and manual transforms, then lens correction. Masks and Retouch follow.

## Android comparison

Android 16 emulator, WebView 133, gesture navigation, 720 × 1560 pixels. The Irris debug host ran a production frontend with simulated Android commands and a synthetic image. The WebView handled touch input and storage. No physical device or native RAW decoding was involved.

| RapidRAW | Thematic | Corrections |
| --- | --- | --- |
| ![Default grid](desktop.png) | ![Light and Color](themes.png) | ![Crop and Lens Correction together](corrections.png) |

Select Custom. Drag Auto Adjust by its left grip from first to third using touch. The arrow buttons offer the same move one row at a time.

| Before drag | After drop | At 150% text size |
| --- | --- | --- |
| ![Auto Adjust first](custom.png) | ![Exposure first](dragged.png) | ![Wrapped heading with check and close controls](large.png) |

Confirm, capture the grid, force-stop the app and reopen the same photo. Switch to RapidRAW, confirm, then return to Custom. The full sequence of 31 tools matched the saved order each time. Move Curves up with the arrow button, confirm, then reset and confirm. After another force-stop and restart both RapidRAW and the custom list matched the original order.

| Saved | Restarted | Back to Custom | Reset |
| --- | --- | --- | --- |
| ![Saved order](saved.png) | ![After restart](restart.png) | ![After mode switch](returned.png) | ![Default restored](reset.png) |

An initial WebView local storage implementation lost the last change when force-stopped directly after the screenshot. The editor now waits for an IndexedDB transaction with strict durability before showing the updated grid. The repeat check used no extra delay after the screenshot.

After the storage error handling changes, the same Android run passed again. All ten screenshots matched the earlier captures pixel for pixel in the app area (720 × 1460 pixels from x = 0, y = 64, excluding system bars). The browser tests also simulate a temporary storage outage and a persistent one. If both read attempts fail, the default grid stays available and sorting is disabled until the editor is reopened, protecting the saved list.
