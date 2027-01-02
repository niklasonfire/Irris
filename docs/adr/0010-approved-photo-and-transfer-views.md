# 10. Use the approved combination for photo, account and transfer views

Accepted on 2 January 2027 for [#55](https://github.com/niklasonfire/Irris/issues/55)
and every ticket that touches the same scenes.

## Context

The photographer compared three layouts in twelve scenes, chose a layout
for each and explicitly approved the assembled flow. C received eight
votes, A received four and B received none. The individual choices decide
which layout to use.

## Decision

Use the [approved offline prototype](https://github.com/niklasonfire/Irris/blob/aa9c017225cfe0eafac38855c3c7b2aed43d9222/docs/design/irris-55/Irris-55-Auswahl.html)
and the [twelve screenshots](https://github.com/niklasonfire/Irris/blob/aa9c017225cfe0eafac38855c3c7b2aed43d9222/docs/design/irris-55/Irris-55-Auswahl.jpg).
The [pinned reference](https://github.com/niklasonfire/Irris/tree/aa9c017225cfe0eafac38855c3c7b2aed43d9222/docs/design/irris-55)
on `prototype/irris-55-approved` applies to every contributor and entry point.
Where earlier studies differ, this decision takes precedence for these scenes.

| Scene in the prototype | Layout | What to preserve |
| --- | --- | --- |
| 1 · Gemischte Auswahl | C · Vergleich | Show eligible and skipped photos side by side, with reasons and a way to resolve ambiguous matches. |
| 2 · Kopie wählen | A · Direkt | Place large previews one above the other with album, file and rating information. |
| 3 · Stapel & Versionen | A · Direkt | Use a two-column grid with a visible current version. |
| 4 · Fotoinfos | C · Vergleich | Show the large preview above details, action targets and conflict entries. |
| 5 · Zwei Bearbeitungen | A · Direkt | Show both edits vertically with direct selection. Explain how to recover the other edit. |
| 6 · Zwei Bewertungen | C · Vergleich | Compare the device and Immich ratings side by side. |
| 7 · Erstabgleich | C · Vergleich | Show the account image header, progress and the meaning of unchecked photos. |
| 8 · Konto | C · Vergleich | Keep the image header, catalog status and pending work together. |
| 9 · Sitzung abgelaufen | C · Vergleich | Explain offline access and offer sign-in for the same account. |
| 10 · Upload planen | A · Direkt | Use the **Direkt / Kopieren** switch from the ballot with mode-specific storage information. |
| 11 · 20 von 50 laufen | C · Vergleich | Show existing and additional originals separately with their album destination. |
| 12 · Lesefehler | C · Vergleich | Distinguish original confirmations from album assignments. Show card safety and file recovery. |

Keep the existing approvals for the [five photo actions](0001-immich-photo-actions.md),
[editor opening](0002-editor-opening.md), [tool drawer](0003-editor-tool-drawer.md),
[range gesture](0004-gallery-selection.md) and [library and transfer flow](0005-library-views-and-foto-upload.md)
where unchanged. The other sixteen demo scenes provide context. Keep all
account, permission, consent and original-retention rules from #55 even
when the prototype simulates or abbreviates an operation.

## Implementation checks

Download and open the HTML locally. The blue arrows change scenes and the
centre opens the scene list. Follow the actual app controls through the entry,
decision and return. For example, scene 1 opens scene 2 and returns to scene 1
with the chosen copy included. Scene 4 leads to different layouts for edits
and ratings. Preserve that distinction when entering from the account.

Link the reference and applicable scenes in tickets and agent briefs. Compare
the implemented flow at phone width, including 320 CSS pixels, enlarged text,
portrait, landscape and both Android navigation modes. Record screenshots and
check neighbouring views. Reuse the approval for unchanged designs and obtain
fresh visual approval for substantial departures. Keep the blue controls,
sample data, voting system and prototype code out of the app.
