# Photos, Library and Foto Upload · #40–54

[ADR 0005](../../adr/0005-library-views-and-foto-upload.md) links to the approved phone prototype.
The German screenshots use 360 × 780 CSS pixels unless marked otherwise. They show the production UI with local test data. The blue prototype controls
are absent. The Android screenshots show a locally signed ARM64 test build using a loopback Immich
fixture. The fixture accepts original multipart uploads, checks file content and returns asset IDs.

## Navigation and selection · #40, #41, #43, #46

| Photos | Selection | More |
| --- | --- | --- |
| ![Date and photo grid](photos.png) | ![Mixed selection](selection.png) | ![Actions and source counts](more.png) |

| Menu | Album | Favourites |
| --- | --- | --- |
| ![Right drawer](menu.png) | ![Album and offline control](album.png) | ![Favourites grid](favorites.png) |

| Offline | Archive | Trash |
| --- | --- | --- |
| ![Offline collection](offline.png) | ![Immich archive](archive.png) | ![Immich trash](trash.png) |

Swipe up, then back down. Check that the header returns without shifting the photo underneath.
Hold a tile, drag in both directions across a date boundary and release. Verify that only the
intended photos remain selected. Open More and inspect which copies each action affects.
Open an album, visit Settings from the menu, and return using Android Back. Repeat from Search.

## One library · #42, #44, #45, #50

| Fotografisch | Kompakt | Hybrid |
| --- | --- | --- |
| ![Large album covers](photographic.png) | ![Compact list](compact.png) | ![Album rows](hybrid.png) |

| Settings | Device albums | Recent edits |
| --- | --- | --- |
| ![Library view and loading animation](settings.png) | ![Device visibility](device.png) | ![Saved edits by edit date](recent.png) |

| Device album | Search | Returning to Photos |
| --- | --- | --- |
| ![Camera photos](camera.png) | ![Search](search.png) | ![Gallery](returned.png) |

## Opening and uploading photos · #47–54

| Open one photo | Card folder | Format filter |
| --- | --- | --- |
| ![Single file and folder options](open.png) | ![RAW and JPEG pairs](source.png) | ![RAW only](raw.png) |

| Transfer directly | Stage on phone | Destination |
| --- | --- | --- |
| ![Direct transfer](direct.png) | ![Staging and cleanup](staged.png) | ![Immich album picker](picker.png) |

| Mixed selection | Waiting for Wi-Fi | One failure |
| --- | --- | --- |
| ![Confirm missing originals](mixed.png) | ![All local copies verified](transfer.png) | ![One missing confirmation](retry.png) |

| Confirmed | All transfers |
| --- | --- |
| ![All 15 files confirmed and removed from staging](completed.png) | ![Job list](jobs.png) |

### Small phones and large text

These captures use 320 × 640 CSS pixels, 125% root font size and a 48 px bottom inset.
Scroll the drawer and transfer options to reach the lower controls. Check the fixed actions
without scrolling, including the two-line confirmation for the mixed selection.

| Drawer | Settings | Compact library |
| --- | --- | --- |
| ![Scrollable drawer](menu-320.png) | ![Wrapping choices](settings-320.png) | ![Card shortcut](compact-320.png) |

| Source | Staging | Confirmation |
| --- | --- | --- |
| ![Format controls](source-320.png) | ![Cleanup choice](staged-320.png) | ![Three originals for ten photos](mixed-320.png) |

The format filter sets the files sent for a shot. As in the approved prototype,
deselecting a shot keeps its tile excluded when switching filters. RAW and JPEG
receive separate confirmations. A pair with one confirmed original preselects
only the missing file.

## Android 16 checks

The test emulator uses a 720 × 1560 display at 320 dpi and a virtual removable volume.
Before updating, select only Kamera and import Foto-12.jpg from Bluetooth. Install the new APK
over the old one with the same test key. The package, UID and data directory stay the same.
Check for the one imported photo and all seven camera photos. Open Settings from the menu
and connect to the fixture. The device-only original has a crossed-out cloud.

Use Android's document picker to grant access to DCIM on the virtual card. Eight JPEGs
produce eight duplicate checks. The server already has seven originals. It receives one
multipart upload of 3,703,496 bytes for 08.JPG. The content digest matches the original.
All eight assets are confirmed. Return to Photos and open 08.JPG.

| Preview 40 | In-place upgrade | Direct transfer |
| --- | --- | --- |
| ![Earlier Photos](before-update.png) | ![All eight photos retained](after-update.png) | ![Eight confirmed originals](direct-android.png) |

The upgrade and direct transfer above were captured during integration of #49. The temporary
Device albums button has since moved to Library. The next three screenshots come from the
#52 build, before automatic cleanup was integrated and the error text was clarified.

Disable Wi-Fi and mobile data. Stage 15 JPEGs from a second folder, eject the card only after
all 15 copies have been checked, stop the app and reopen it offline. Restore Wi-Fi and
simulate HTTP 503 for the final file. A matching asset in the trash does not count until
restored. Restart at 14 confirmations with the card still absent. Remove the failure and
retry. Only the missing file needs sending. After reinserting the card, the checksums of
all 15 originals still match.

| No network | Restart without card | Retry |
| --- | --- | --- |
| ![Copies ready](secured-android.png) | ![Fourteen receipts](restarted-android.png) | ![Fifteen receipts](complete-android.png) |

After installing the cleanup implementation, open the older job. Its choice defaults to
keeping the copies. Select **Remove copies from phone**. The app verifies the 15 Immich
receipts and reports success. Add a synthetic uncompressed DNG and a JPEG already in
Immich, both named 00. The Android picker lists 17 photos. Irris groups the pair and
counts 16 shots. The transfer selects only the missing 528,384-byte DNG. The fixture
receives exactly those bytes. The app removes the temporary copy automatically.
Verify that all 17 card originals and both sidecars still have their previous checksums.

| Manual removal | Automatic removal enabled | DNG confirmed |
| --- | --- | --- |
| ![Existing job](manual.png) | ![Copy first, then clean up](automatic.png) | ![Automatic removal completed](cleaned.png) |

### Opening an original in its folder

Open the JPEG and DNG through **Open photo from folder**. Save an exposure change
to each. Android writes 00.JPG.rrdata and 00.DNG.rrdata next to their originals.
Open each entry through Recently edited and verify that the Light tool restores +0.70 EV.
While editing the JPEG, change the folder sidecar from outside the app. A new adjustment
stays local. The file on the card retains the external change.

| JPEG reopened | DNG reopened | Concurrent change |
| --- | --- | --- |
| ![JPEG exposure](jpeg.png) | ![DNG exposure](dng.png) | ![Local copy notice](conflict.png) |

### Navigation modes and saved preferences

Choose Compact and Focus. Install the next test APK over the previous one and open
Library, then Settings. The two choices persist independently. Switch to Hybrid, check
the album rows and swipe horizontally. On the 320 × 640 dp display with 125% system text
and three-button navigation, open the detected card. All 17 files are confirmed and the
Next button is disabled. Go back, change the layout in Settings and return to Library.

| Settings after update | Compact | Hybrid |
| --- | --- | --- |
| ![Saved choices](android-settings.png) | ![Compact list](android-compact.png) | ![Album rows](android-hybrid.png) |

| Photographic | Card shortcut | All originals known |
| --- | --- | --- |
| ![Large covers](android-photo.png) | ![SD card in Library](android-card.png) | ![No duplicate job](android-grid.png) |

### Coverage and limits

The local checks included TypeScript, lint, all 21 locales, nine Node test files, seven
SQLite timeline tests, four Android unit tests and the Android ARM64 release build with
a temporary test signature. The full Chromium run passed 228 checks. The final scrollbar
change was covered by a follow-up run of 33 album and upload checks and verified on
Android. To repeat the browser run, use the [gallery verification setup](../../gallery-verification.md).
The fixtures and test keys are outside the app. A physical reader, a second physical
card, a production signature and a live Immich deployment were outside this test run.

## Image credits

The screenshots contain cropped Ubuntu Wallpapers under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) by mendhak
(*Bluebells Suspended in Time*, *Red Acer*), Hajime Mizuno (*Big Dipper*,
*Winter Grand Triangle*), manuej (*Vor*), osselo (*Ask a friend*), jdituicha (*Raccoon*) and
vale1ntin0omf (*Electric Veins of the Storm*), plus samples from GNOME Settings
and icons from Lucide.
