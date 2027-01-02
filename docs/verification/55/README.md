# Photos, Immich and transfers · [#55](https://github.com/niklasonfire/Irris/issues/55)

Compare these German app captures with the [approved twelve scenes](https://github.com/niklasonfire/Irris/blob/aa9c017225cfe0eafac38855c3c7b2aed43d9222/docs/design/irris-55/Irris-55-Auswahl.jpg)
and [offline walkthrough](https://github.com/niklasonfire/Irris/blob/aa9c017225cfe0eafac38855c3c7b2aed43d9222/docs/design/irris-55/Irris-55-Auswahl.html).
The scene numbers and letters follow [ADR 0010](../../adr/0010-approved-photo-and-transfer-views.md).
The [library and upload flow](../../adr/0005-library-views-and-foto-upload.md) supplies the surrounding screens.

Playwright drove the app in Chromium with local fixtures for Tauri commands, Immich and the
Android transfer queue. The fixtures assign thumbnails independently of file identity.
The two candidates in 2A therefore have different pictures. The device-only rows in 1C
have no thumbnails.

The inline images show 360 × 780 CSS pixels. The links below each image give the
width of three more captures. All views have a 24 px top inset.

| Root font size | Portrait | Landscape |
| --- | --- | --- |
| 100% | 360 × 780, 16 px below | 780 × 360, 16 px below |
| 125% | 320 × 640, 48 px below | 720 × 340, 48 px on the right |

On short screens, scroll the comparison above the fixed actions to see all choices.

## Selection and versions

| 1C · Mixed selection | 2A · Preferred copy | 3A · Stack |
| --- | --- | --- |
| ![Two eligible photos beside four skipped photos and their reasons](01-selection.jpg) | ![Two vertical previews with the Travel copy selected](02-copy.jpg) | ![Four versions in two columns with b.jpg marked as current](03-versions.jpg) |
| [320](01-selection-320.jpg) · [780](01-selection-780.jpg) · [720](01-selection-720.jpg) | [320](02-copy-320.jpg) · [780](02-copy-780.jpg) · [720](02-copy-720.jpg) | [320](03-versions-320.jpg) · [780](03-versions-780.jpg) · [720](03-versions-720.jpg) |

- **Bewerten** starts with two eligible photos out of six. Choosing `woods.jpg` in
  **Travel** returns to [three eligible photos](02-return.jpg). Pressing Back
  at this point sends no rating.
- Opening [y.jpg, third of four in the stack](03-member.jpg), then pressing Back
  restores [b.jpg, second of three in the outer series](03-return.jpg).

## Photo information and conflicts

| 4C · Photo information | 5A · Edits | 6C · Ratings |
| --- | --- | --- |
| ![Large preview above match, rating target, edit conflict and preview source](04-info.jpg) | ![Warm and monochrome edits one above the other with snapshot guidance](05-edits.jpg) | ![Five and two stars side by side, last common rating three stars](06-ratings.jpg) |
| [320](04-info-320.jpg) · [780](04-info-780.jpg) · [720](04-info-720.jpg) | [320](05-edits-320.jpg) · [780](05-edits-780.jpg) · [720](05-edits-720.jpg) | [320](06-ratings-320.jpg) · [780](06-ratings-780.jpg) · [720](06-ratings-720.jpg) |

- **Bearbeitungen vergleichen** opens 5A. Selecting the [device edit](05-device.jpg)
  and pressing Back returns to [the same unresolved entry](04-info.jpg).
  Open [Zwei Bearbeitungen from the account](05-account.jpg) and confirm the
  [Immich edit](05-immich.jpg). The [account screen](05-return.jpg) explains
  where to find the other edit under **Verlauf → Snapshots** in the editor.
- **Unterschiedliche Bewertungen** in 8C opens 6C. Confirming the device value
  clears the conflict. The fixture received one five-star rating for `b.jpg`.
  The favourite stayed set.

## Immich account

| 7C · Initial sync | 8C · Connected | 9C · Session expired |
| --- | --- | --- |
| ![8,420 photos checked and a warning about unchecked photos](07-sync.jpg) | ![Current catalogue, transfers and a pending rating conflict](08-account.jpg) | ![Offline access explained with a sign-in action](09-expired.jpg) |
| [320](07-sync-320.jpg) · [780](07-sync-780.jpg) · [720](07-sync-720.jpg) | [320](08-account-320.jpg) · [780](08-account-780.jpg) · [720](08-account-720.jpg) | [320](09-expired-320.jpg) · [780](09-expired-780.jpg) · [720](09-expired-720.jpg) |

**Fotos ansehen** returns to the grid during sync. Irris cannot yet tell whether
unchecked photos have a backup. Once the catalogue is current, **Offene Änderungen** can
still contain conflicts. After expiry, **Erneut anmelden** opens the
[sign-in form for the same server](09-login.jpg) with password and OAuth options.

## Planning and recovering transfers

| 10A · Stage on the phone | 11C · Overlapping selection | 12C · Read error |
| --- | --- | --- |
| ![Kopieren selected, 120 MB needed and automatic cleanup enabled](10-plan.jpg) | ![20 originals already queued and 30 additional originals for Fotos](11-overlap.jpg) | ![249 of 250 originals confirmed, 12 album assignments open and card still needed](12-recovery.jpg) |
| [320](10-plan-320.jpg) · [780](10-plan-780.jpg) · [720](10-plan-720.jpg) | [320](11-overlap-320.jpg) · [780](11-overlap-780.jpg) · [720](11-overlap-720.jpg) | [320](12-recovery-320.jpg) · [780](12-recovery-780.jpg) · [720](12-recovery-720.jpg) |

- **Foto Upload** opens the card folder. Switching from [Direkt](10-direct.jpg) to
  **Kopieren** shows the storage and cleanup choices. Back retains
  [all 15 selected files](10-source-320.jpg).
- After reloading a job with 20 originals, selecting 50 shows only 30 new uploads.
  This run targets **Fotos** without an extra album. Back returns to
  [the 50 selected files](11-return-320.jpg) and leaves one job in the queue.
- **Datei prüfen** leads to the [warning before excluding DSC_8396.JPG](12-exclude.jpg).
  Back cancels exclusion. The card remains in use. Reopening the job after a page
  reload still shows 249 confirmations and the failed file. The browser issued
  no staging or upload commands while the simulated Android queue owned the job.

## Device checks still needed

The browser simulated the safe areas and invoked the app’s Back handler. Repeat on
ARM64 Android with gestures and three-button navigation. Check system Back, rotation,
permission changes, backgrounding and process restart. Use a physical reader and a
test Immich server to verify card release, notifications, original bytes, album
assignments and cleanup after interruption.

## Image credits

The captures include cropped Ubuntu Wallpapers under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) by mendhak
(*Bluebells Suspended in Time*, *Red Acer*), Hajime Mizuno (*Big Dipper*,
*Winter Grand Triangle*), manuej (*Vor*), osselo (*Ask a friend*), jdituicha
(*Raccoon*) and vale1ntin0omf (*Electric Veins of the Storm*), plus samples
from GNOME Settings and icons from Lucide.
