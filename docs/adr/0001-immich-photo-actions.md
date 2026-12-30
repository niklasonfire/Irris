# 1. Use the combined layout for Immich photo actions

Accepted on 30 December 2026.

## Context

The viewer needs fast access to editing and common photo actions. Reviewing
a series also needs ratings and a filmstrip. Keeping every control on screen
would take space away from the photo. Adding a separate toolbar in each
feature would make the same action move or behave differently across views.

## Decision

Use the **Kombi** design (variant D). Keep the direct actions from A, the
expandable menu from B and the optional review controls from C. The user
selected this combination after trying the mobile prototype.

![Approved prototype showing the viewer, More and review mode](0001-immich-photo-actions.png)

The German labels below identify the approved controls. Use the app's
translations in production. Read the five positions in interface order.

| Context | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- |
| Viewer | Favorit | Bewerten | Bearbeiten | Album | Mehr |
| Sichten | Favorit | Ablehnen | Bearbeiten | Album | Mehr |
| Multiple selection | Favorit | Bewerten | Ablehnen | Album | Mehr |

- In the viewer, show the current rating and album context above the bar.
  Keep the existing zoom, stack and information controls in the header.
- **Mehr** opens a shared bottom sheet over the current view. Put contextual
  actions here, including removing a photo from the open album, archiving
  and offline availability. Keep the trash action visually separate and
  state which photos or versions it affects.
- **Sichten** reveals the filmstrip, five stars and optional automatic
  advance. The second shortcut becomes **Ablehnen**. **Fertig** returns
  to the same photo in the regular viewer. Editing stays in the centre.
- Use the same selection bar in the gallery, albums and search results.
  Share the action definitions, ordering, labels, icons, eligibility,
  confirmation and feedback across all entry points. Filter by context and
  permissions. Extend the shared pattern when a new action needs it.
- Put additional actions in **Mehr** by default. Changing the fixed slots
  is a design decision shared by all entry points.

## Implementation checks

Follow the [editor layout](../editor-layout.md), [bottom bar](../verification/26/README.md)
and [mobile consistency](../verification/27/README.md) rules for photo bounds,
touch targets, text scaling and system insets. Check the same action from
all applicable entry points, including a mixed selection, missing permissions
and offline use. Keep the action target explicit when a gallery item
represents both a device photo and an Immich asset, or a stack.

The reference shows simulated data and controls. The prototype switcher,
sample data and simulated server behaviour stay on the local prototype
branch `prototype/immich-actions` at `59fc56c`. Production work uses the
existing viewer and real Immich integration.
