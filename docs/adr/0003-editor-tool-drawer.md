# 3. Open portrait Tools to 60% of the editor height

Accepted on 30 December 2026 after the device review of Preview 39.
This refines the [tool selection flow](0002-editor-opening.md) from
[#37](https://github.com/niklasonfire/Irris/issues/37).

## Context

The tool picker used the space reserved for shortcuts and the action bar.
At 360 × 780 with German labels, only two rows were readable. The user
approved **variant A** from the offline comparison.

![Approved variant A at 360 × 780](0003-editor-tool-drawer.png)

## Decision

In portrait, slide the picker up from the bottom until the top edge reaches
40% of the usable editor height, measured from the top after system insets.
At 360 × 780 this places the top edge at 312 px and shows four complete
rows. Respect reduced motion. Keep the existing side panel in short landscape.

The drawer overlays the photo. Keep the fitted image, tool order and
shortcuts in place. Show transfer and preparation status above the drawer
while there is room. When the keyboard opens, keep the search field and
results accessible. Finishing the first render must not move a search
result under the user's finger.

The image uses “Bluebells Suspended In Time” by mendhak from Ubuntu
Wallpapers. The crop and depiction of the photo are shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
