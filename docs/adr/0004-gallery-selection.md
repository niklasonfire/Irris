# 4. Select a range of Immich photos by holding and dragging

Accepted on 31 December 2026 after the user approved the offline prototype.

[ADR 0005](0005-library-views-and-foto-upload.md) supersedes the separate
local selection and extends this gesture to mixed selections. Its rules
for Immich actions still require an unambiguous target.

## Context

Selecting several photos used to require a separate Select button and
one tap per photo. The pressed button covered the thumbnail with a dark
background, making it hard to see which photo was under the finger.

## Decision

Use the same gesture wherever the Immich grid appears, including the
gallery, albums and search. Remove the Immich Select button. Keep the
separate local selection for uploads, merges and collages.

![Approved flow from browsing to selecting photo 2, extending to photo 8 and returning to photo 5](0004-gallery-selection.jpg)

- A tap opens a photo. Holding it for about 420 ms starts selection with
  that photo. Swiping before the hold scrolls the grid. Pinch still zooms.
- Dragging without lifting the finger selects the inclusive range in grid
  order, across rows and dates. In a three-column grid, dragging from
  photo 2 straight down to photo 8 selects all seven photos from 2 to 8.
  Hold at the top or bottom edge to keep scrolling.
- Starting on a selected photo removes the range. On reversal, restore
  the previous state of each photo that leaves the range. Releasing
  keeps the result. Subsequent taps toggle individual photos.
- Keep thumbnails visible while pressing. Use the existing yellow outline,
  check mark and count. Keep the [five actions](0001-immich-photo-actions.md)
  and eligibility rules, including exclusions for local-only photos and
  ambiguous matches. Back leaves selection.

The offline HTML and its demonstration controls are on the local branch
`prototype/gallery-selection` at `1841008`. The top prototype strip in
the reference is for the review only.

The reference uses resized and cropped Ubuntu Wallpapers under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The images are *Vor* by manuej, *Bluebells Suspended In Time* and
*Red Acer* by mendhak, *Big Dipper* and *Winter Grand Triangle* by
Hajime Mizuno, *Ask a friend* by osselo and *Electric Veins of the
Storm* by vale1ntin0omf.
