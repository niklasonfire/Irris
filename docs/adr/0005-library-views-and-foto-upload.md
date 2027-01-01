# 5. Offer three library views and one Foto Upload flow

Accepted on 31 December 2026 after review of the offline prototype.
This decision replaces the separate local selection in
[ADR 0004](0004-gallery-selection.md). It describes the target design.

## Context

The gallery put device visibility, file import, local selection and two
Immich destinations above the first photo. Photographers also need to
transfer a shoot from a camera card to Immich without maintaining a second
photo library on their phone.

## Navigation and library

Use **Fotos · Bibliothek · Suche**. Give each overview and its subpages
one header. Put the page title on the left, a back arrow on subpages and
the menu on the right. Hide the header when scrolling down and reveal it
when scrolling up. Start Fotos with the date and the grid. Keep the
viewer, editor and active selection controls specific to those modes.

![Fotos and the approved Fotografisch, Kompakt and Hybrid views](0005-library-views.jpg)

All three presentations are approved. Start with **Hybrid** on a device
without a saved choice. Let the user switch in **Menü →
Einstellungen → Bibliotheksansicht**. Remember one choice per device
across restarts and upgrades, independently of the
[loading animation](0002-editor-opening.md).

| Choice | Album presentation |
| --- | --- |
| Fotografisch | Large covers with titles and photo counts |
| Kompakt | Short lists with thumbnails and counts |
| Hybrid | Horizontal album rows above a vertical list of collections |

Keep the same destinations and actions in each view. Show Immich albums
first, then **Auf diesem Gerät**. Let users open each device album and
choose whether it appears in Fotos. Keep favourites, recent edits and
offline photos together. Put **Archiv** and **Papierkorb** below them.
Both belong to Immich. Keep device albums and other local features usable
without an Immich account.

Use the [hold and drag gesture](0004-gallery-selection.md) across sources.
Keep the [five shared actions](0001-immich-photo-actions.md). Put uploads,
merges and collages in **Mehr**. When connected, mark device-only photos
with a crossed-out cloud. For a mixed selection, show how many originals
need uploading before adding the whole selection to an Immich album.
Ask before uploading. Keep ambiguous matches ineligible for remote writes.
State which Immich copies archive and trash affect. Preserve device originals.

For a single device photo, follow **IMG_6479.JPG** in the approved prototype
below. Show **Auf diesem Gerät** above the same five actions as in the
Immich viewer. **Bearbeiten** opens the shared editor even without an
account. Return to the same photo on close. **Favorit** and **Bewerten**
require a matching Immich photo. **Album** must ask before uploading.

## One transfer flow

The right-hand menu separates **Foto öffnen** (edit one file), **Foto Upload**
(transfer photos to Immich) and **Übertragungen** (manage jobs). A detected
SD card offers the same Foto Upload entry in Bibliothek. Changing the
library view preserves the source, selection, destination, transfer options
and running jobs.

![Shared selection, transfer options, waiting, retry and completion](0005-foto-upload.jpg)

- Show the chosen folder as a grid. Group RAW/JPEG pairs, support format
  filters, mark existing files and preselect new files. Allow an optional
  existing or new Immich album.
- Transfer directly from the card or copy the selection to temporary
  phone storage first. Leave card originals untouched. Tell the user when
  the card can be removed. For staged transfers this requires a complete
  local copy.
- Allow offline staging. Resume interrupted jobs, including after restart.
  Wait for Wi-Fi unless the user enables mobile data.
- Offer automatic cleanup, enabled by default. Keep **all** temporary
  copies until Immich has confirmed **every** file in the job. A failed
  final file still blocks cleanup. Retry missing transfers and offer manual
  removal after confirmation if automatic cleanup is off.
- Confirmed assets appear through Immich in Fotos. Temporary copies stay
  out of the gallery.

## Binding reference for every ticket

Open the [approved offline prototype](https://github.com/niklasonfire/Irris/blob/98c22ce7dbc5b1db322ff78d5875eb7eb51abdda/docs/design/foto-upload/Irris-Foto-Upload.html)
before implementing a ticket. Follow the relevant flow from its entry
point through the return path. Use the screenshots for
[navigation and selection](https://github.com/niklasonfire/Irris/blob/98c22ce7dbc5b1db322ff78d5875eb7eb51abdda/docs/design/foto-upload/Navigation.jpg),
[settings](https://github.com/niklasonfire/Irris/blob/98c22ce7dbc5b1db322ff78d5875eb7eb51abdda/docs/design/foto-upload/Einstellungen.jpg),
[the three library views](https://github.com/niklasonfire/Irris/blob/98c22ce7dbc5b1db322ff78d5875eb7eb51abdda/docs/design/foto-upload/Bibliothek-ABC.jpg)
and [Foto Upload](https://github.com/niklasonfire/Irris/blob/98c22ce7dbc5b1db322ff78d5875eb7eb51abdda/docs/design/foto-upload/Foto-Upload.jpg).
The blue comparison controls, simulation, example data and prototype code
stay out of production.

Reuse shared navigation, grid gestures, photo actions and transfer state.
Extend the common component or behaviour when another screen needs it.
All library views consume the same data and invoke the same actions.
Keep one Foto Upload flow across all entry points. Preserve unfinished
work when switching views. Maintain the existing entry to a function until
its replacement works, then remove the redundant control.

Compare the implemented mobile UI with the approved state at phone width.
Show the result and verify the interaction through the affected neighbouring
screens. For substantial changes beyond the reference, obtain explicit
visual approval before implementing the change.

The screenshots include cropped Ubuntu Wallpapers under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) by mendhak
(*Bluebells Suspended in Time*, *Red Acer*), Hajime Mizuno (*Big Dipper*,
*Winter Grand Triangle*) and vale1ntin0omf (*Electric Veins of the Storm*),
plus sample photos from GNOME Settings and icons from Lucide.
