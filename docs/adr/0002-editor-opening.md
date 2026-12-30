# 2. Open the Immich editor on the viewer preview

Accepted on 30 December 2026 for [#36](https://github.com/niklasonfire/Irris/issues/36),
[#37](https://github.com/niklasonfire/Irris/issues/37),
[#38](https://github.com/niklasonfire/Irris/issues/38) and
[#39](https://github.com/niklasonfire/Irris/issues/39).

## Context

A slow original download used to keep the user in the viewer. The editor
then needed additional time to reconcile metadata, decode the file and
render the first frame. The user can choose a tool during both waits.

## Decision

The centre action from [ADR 0001](0001-immich-photo-actions.md) opens the
editor immediately. Fit the existing preview into the [editor area](../editor-layout.md)
once. Keep that fit through the download, tool search and preparation when
the aspect ratio stays the same. Keep pinning and separate snapshot
restoration in their existing flows.

Use the [approved offline study](https://github.com/niklasonfire/Irris/blob/82e74f7305d10879e9a53be1d0b62b04da20bc3c/docs/design/editor-ladestart/README.md)
as the visual reference. The
[comparison at 46%](https://github.com/niklasonfire/Irris/blob/82e74f7305d10879e9a53be1d0b62b04da20bc3c/docs/design/editor-ladestart/Vergleich.png)
shows the three settings below alongside the discarded colour-only experiment.

| Ladeanimation | Preview during transfer | Progress |
| --- | --- | --- |
| D · Nur Fortschritt | Unchanged | Strip below the header |
| B · Fokus | Sharper as more bytes arrive | Compact panel with a bar |
| C · Pixelinseln | Sharp regions grow across a muted mosaic | Compact badge with a ring |

Use C for the initial device comparison until the user chooses a mode.
Keep an explicit choice across restarts and upgrades. Show percentages only
when the size is known. A cache hit skips transfer. During preparation show
the clear preview in every mode. Honour reduced motion and skip the image
effects. The comparison controls and simulated timing belong to the study.

Follow the [tool sequence](https://github.com/niklasonfire/Irris/blob/82e74f7305d10879e9a53be1d0b62b04da20bc3c/docs/design/editor-ladestart/Ablauf.png).
Keep the saved shortcuts, Looks and searchable tool grid available. A selection
may change before the image is ready. Only the first decoded editor frame
unlocks edits, confirmation and export. Preserve an open search and its text.
Back dismisses the active sheet or tool first. The header arrow cancels
opening and returns to the same photo.
