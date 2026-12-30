# Opening the Irris editor

This study records the interaction and visual references for opening an Immich photo in the editor. The fixed viewer actions follow [ADR 0001](../../adr/0001-immich-photo-actions.md). The editor takes over as soon as the user taps **Bearbeiten**. The first editable frame unlocks the selected tool without a second tap.

## Try it offline

Download [Irris-Ladestart.html](Irris-Ladestart.html) and open the saved file in a browser. Tap **Bearbeiten**, open **Tools** and pick **Belichtung** during the simulated download. Try the slider again after the image is ready. The arrows let you compare variants at the same progress. **S/W** switches the sample to monochrome. The file also includes screenshots for viewers that block JavaScript.

| Prototype | Menu label | Behaviour |
| --- | --- | --- |
| D | Nur Fortschritt | The preview stays intact. A separate bar shows download progress. |
| B | Fokus | The preview gradually comes into focus. |
| C | Pixelinseln | Sharp regions grow outwards from multiple points in a pixelated preview. This also works in monochrome. |

The initial comparison build defaults to **Pixelinseln** when the user has no saved preference. Keep an explicit choice across restarts and upgrades. A (**Farbinseln**) remains in this historical comparison only.

The blue prototype controls, simulated durations, sample tools and fixture photo are for review only. The actual preference belongs in the existing settings menu. This study shows the effects and the editor flow. It does not show the layout of that settings entry.

## Visual references

[Watch the 11-second interaction with variant C](Irris-Pixelinseln.mp4)

![Three selected variants and the original colour-only experiment at 46% download](Vergleich.png)

![Selecting exposure during download, waiting for preparation and adjusting a monochrome photo](Ablauf.png)

## Credits

The sample photograph is “Bluebells Suspended In Time” by mendhak from Ubuntu Wallpapers. The crop, effects and images of the photograph are shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The HTML includes the Lucide and Feather icon licences.
