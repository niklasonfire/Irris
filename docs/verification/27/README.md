# Mobile consistency audit · #27

## What changed

- In the viewer, editor and render log, the back target now starts at (8, 4) and measures 48 × 48 CSS pixels relative to the safe content area in portrait. The log used (16, 16). The title begins at x = 64. Entering the editor previously moved the file name left by 4 pixels and changed it from 18 to 13 pixels at default scale. Long names truncate to leave all actions accessible.
- The common header uses a 56 pixel minimum, 24 pixel action icons and an 18 pixel title at default scale. Album and search results previously used 48 pixel subheaders. The app header reserves 16 pixels at the start for the brand. Full-screen actions align at the other end. Empty gallery, album and offline search messages now use the same 16 pixel gutter as content.
- Local and Immich Edit use the same sliders icon at 20 pixels. The three-item bars retain 22 pixel icons and 13 pixel labels. Only the current destination gets the yellow underline. The editor actions open sheets and have no persistent destination. Local sidecar export and Immich pinning stay distinct.
- Gallery actions share space according to their longest words. At 320 pixels and 125% text, Gerätealben previously split before the final two letters. Neutral gallery, viewer and primary actions lighten on press. The pressed Import background changed from #282828 to #ffb900 with #121212 text, raising contrast from 1.27 to 10.88. Disabled actions use the existing disabled colour once instead of dimming that colour again. Selected or expanded icon buttons share an inset outline and fill. Keyboard focus retains the two-pixel outline.
- Metadata and Immich action panels now respect system insets. Editor sheets and the Merge chooser share their backdrop, padding and maximum height. Full-screen diagnostics and conflict comparison, plus the shared RapidRAW merge and collage panels, respect the safe area. The render log ignores a delayed close event when its dialog has already reopened in React Strict Mode.

## Inventory and intentional differences

| Surface | Compared controls and behaviour |
| --- | --- |
| Photos, local files, camera albums and Immich timeline | Import, folder picker, album access, grid, selection and month scrubber. The grid stays edge to edge. Camera badges and stack counts overlay images. Permission prompts and the system document picker belong to Android. |
| Import progress and results, original uploads, retry and offline queues | Text actions and progress rows use the normal touch minimum. Error text and the warning sign distinguish failure from a status message. Import results and upload lists scroll within Photos. |
| Selection, Merge, HDR, panorama, focus stack, burst denoise, long exposure, Frame Editor and collage | Selection replaces gallery shortcuts. Cancel remains reachable at the bottom of the chooser. Shared RapidRAW dialogs preserve their own preview and processing controls. |
| Albums, album contents, offline downloads, Search, people, places and results | Result headings and back targets match. Filters show selection, person thumbnails use a grid and place names use rows. Album pinning needs a separate status row. |
| Sign-in, profile, cache, logout, AI settings and app updates | Settings groups align labels, fields and section headings on the same gutter. Channel and provider choices retain mode buttons. Download progress, retry and installer permissions remain contextual. |
| Render log | Full-screen back and refresh flank the heading. The read-only log stays monospace. Empty logs disable copy and clear. Android Back closes the dialog. |
| Local, device and Immich viewer, zoom, metadata, versions, original choice, pin plan and download | Common photo header, photo inset and metadata panel. The viewer can hide actions for unavailable originals. Temporary actions float above the bottom edge. The stack strip scrolls sideways. |
| Sync conflict and missing resources | Cancel uses the standard icon target. Two full-image choices stay vertical in portrait and side by side in landscape. The instruction uses the smaller text size so that both previews stay legible. |
| Editor startup, preview, analytics, undo, redo, original comparison | Back and the title align with the viewer. The histogram and waveform are optional. Pending operations and unavailable history steps disable their actions. |
| Looks, Tools, order preferences, history, snapshots, export and sharing | Common sheet title and close target. Tool tiles stay in three columns. Order editing adds confirm and drag handles. History and export use rows to accommodate descriptions. See [order verification](../28/README.md). |
| Light, curves, colour, details, effects and their parameter lists, value entry and gesture help | The 31-tool registry in MobileTools.tsx shares the editor header, Cancel and Confirm. Numeric parameters use the ruler and precision entry. Curves, colour wheels and image points keep their own gesture areas. Mode buttons select alternatives and switches toggle independent options. |
| Crop, transforms, lens corrections, masks, AI masks, retouch, models and resource prompts | Crop needs uncropped edges. Handles and strokes remain anchored to the image. Resource prompts may temporarily occupy tool space. Landscape moves extended controls to the side. See [preview verification](../29/README.md). |

## Android comparison

Baseline 1732509 and the updated production frontend ran inside the Irris Android debug host on the same Android 16 emulator with WebView 133, portrait, two device pixels per CSS pixel, German and 125% root font size. The synthetic photo and simulated Android and Immich commands were identical. Android rendered its system bars. One 720 × 1560 gallery capture shows the thumbnail placeholder during loading.

For each display size, switch Android navigation, restart the host and repeat Photos → Albums → Dolomites → Search → Profile → Render log → Photos → Irris.jpg → Edit Image → Tools → Exposure. The app header ends at y = 56 in the WebView. The bottom bar stays 56 CSS pixels high through Photos, album, search, profile, viewer, editor and Exposure. The log replaces navigation with its own actions. The tool sheet covers navigation while open. See also [the native bar comparison](../26/README.md).

| Display | Navigation | WebView in CSS pixels | Bar top → bottom in CSS pixels |
| --- | --- | --- | --- |
| 720 × 1560 | Gestures | 360 × 732 | 676 → 732 |
| 720 × 1560 | Three buttons | 360 × 708 | 652 → 708 |
| 848 × 1640 | Gestures | 424 × 772 | 716 → 772 |
| 848 × 1640 | Three buttons | 424 × 748 | 692 → 748 |

### 720 × 1560 with gestures

| Stage | Gallery | Album | Log |
| --- | --- | --- | --- |
| Before | ![gallery before](before-720x1560-gestural-gallery.png) | ![album before](before-720x1560-gestural-album.png) | ![log before](before-720x1560-gestural-log.png) |
| After | ![gallery after](after-720x1560-gestural-gallery.png) | ![album after](after-720x1560-gestural-album.png) | ![log after](after-720x1560-gestural-log.png) |

| Stage | Viewer | Editor | Tools |
| --- | --- | --- | --- |
| Before | ![viewer before](before-720x1560-gestural-viewer.png) | ![editor before](before-720x1560-gestural-editor.png) | ![tools before](before-720x1560-gestural-tools.png) |
| After | ![viewer after](after-720x1560-gestural-viewer.png) | ![editor after](after-720x1560-gestural-editor.png) | ![tools after](after-720x1560-gestural-tools.png) |

Additional checks for [search after](after-720x1560-gestural-search.png), [profile after](after-720x1560-gestural-profile.png), [exposure after](after-720x1560-gestural-exposure.png).

### 720 × 1560 with three buttons

| Stage | Gallery | Album | Log |
| --- | --- | --- | --- |
| Before | ![gallery before](before-720x1560-threebutton-gallery.png) | ![album before](before-720x1560-threebutton-album.png) | ![log before](before-720x1560-threebutton-log.png) |
| After | ![gallery after](after-720x1560-threebutton-gallery.png) | ![album after](after-720x1560-threebutton-album.png) | ![log after](after-720x1560-threebutton-log.png) |

| Stage | Viewer | Editor | Tools |
| --- | --- | --- | --- |
| Before | ![viewer before](before-720x1560-threebutton-viewer.png) | ![editor before](before-720x1560-threebutton-editor.png) | ![tools before](before-720x1560-threebutton-tools.png) |
| After | ![viewer after](after-720x1560-threebutton-viewer.png) | ![editor after](after-720x1560-threebutton-editor.png) | ![tools after](after-720x1560-threebutton-tools.png) |

Additional checks for [search after](after-720x1560-threebutton-search.png), [profile after](after-720x1560-threebutton-profile.png), [exposure after](after-720x1560-threebutton-exposure.png).

### 848 × 1640 with gestures

| Stage | Gallery | Album | Log |
| --- | --- | --- | --- |
| Before | ![gallery before](before-848x1640-gestural-gallery.png) | ![album before](before-848x1640-gestural-album.png) | ![log before](before-848x1640-gestural-log.png) |
| After | ![gallery after](after-848x1640-gestural-gallery.png) | ![album after](after-848x1640-gestural-album.png) | ![log after](after-848x1640-gestural-log.png) |

| Stage | Viewer | Editor | Tools |
| --- | --- | --- | --- |
| Before | ![viewer before](before-848x1640-gestural-viewer.png) | ![editor before](before-848x1640-gestural-editor.png) | ![tools before](before-848x1640-gestural-tools.png) |
| After | ![viewer after](after-848x1640-gestural-viewer.png) | ![editor after](after-848x1640-gestural-editor.png) | ![tools after](after-848x1640-gestural-tools.png) |

Additional checks for [search after](after-848x1640-gestural-search.png), [profile after](after-848x1640-gestural-profile.png), [exposure after](after-848x1640-gestural-exposure.png).

### 848 × 1640 with three buttons

| Stage | Gallery | Album | Log |
| --- | --- | --- | --- |
| Before | ![gallery before](before-848x1640-threebutton-gallery.png) | ![album before](before-848x1640-threebutton-album.png) | ![log before](before-848x1640-threebutton-log.png) |
| After | ![gallery after](after-848x1640-threebutton-gallery.png) | ![album after](after-848x1640-threebutton-album.png) | ![log after](after-848x1640-threebutton-log.png) |

| Stage | Viewer | Editor | Tools |
| --- | --- | --- | --- |
| Before | ![viewer before](before-848x1640-threebutton-viewer.png) | ![editor before](before-848x1640-threebutton-editor.png) | ![tools before](before-848x1640-threebutton-tools.png) |
| After | ![viewer after](after-848x1640-threebutton-viewer.png) | ![editor after](after-848x1640-threebutton-editor.png) | ![tools after](after-848x1640-threebutton-tools.png) |

Additional checks for [search after](after-848x1640-threebutton-search.png), [profile after](after-848x1640-threebutton-profile.png), [exposure after](after-848x1640-threebutton-exposure.png).

## Browser comparison

Chromium, 320 × 640, German, 125% text, simulated 48 pixel bottom inset. The empty strip represents reserved system space.

| Stage | Gallery | Import held | Metadata | Tools |
| --- | --- | --- | --- | --- |
| Before | ![gallery before](before-320-gallery.png) | ![press before](before-320-press.png) | ![metadata before](before-320-metadata.png) | ![tools before](before-320-tools.png) |
| After | ![gallery after](after-320-gallery.png) | ![press after](after-320-press.png) | ![metadata after](after-320-metadata.png) | ![tools after](after-320-tools.png) |

The search result uses the same header as an open album. The two conflict choices deliberately use the same test image with different timestamps. Selecting one local file keeps multi-image actions disabled in Merge. Hold Open Folder to compare its fill with the idle gallery above.

| Stage | Search results | Conflict | Merge | Folder held |
| --- | --- | --- | --- | --- |
| Before | ![results before](before-320-results.png) | ![conflict before](before-320-conflict.png) | ![merge before](before-320-merge.png) | ![folder before](before-320-folder.png) |
| After | ![results after](after-320-results.png) | ![conflict after](after-320-conflict.png) | ![merge after](after-320-merge.png) | ![folder after](after-320-folder.png) |

With Vite, Playwright and Chromium available, run `node --test tests/browser/startup.cjs tests/browser/editor.cjs`. Checks include the gallery label, pressed contrast, log dismissal, title and back position, metadata, Merge and the Frame Editor error footer. Additional Chromium checks covered Photos, viewer, albums, album contents, search and profile at 375 × 780 in English and Arabic and 580 × 320 in German with enlarged text.

The inventory includes a source review of all mobile surfaces. Screenshots cover the flows above. Browser tests open the tool grid and individual modules. Native permission dialogs, every processing and network failure, real uploads, installer flows, actual merge results, AI inference and physical devices were outside the visual run.
