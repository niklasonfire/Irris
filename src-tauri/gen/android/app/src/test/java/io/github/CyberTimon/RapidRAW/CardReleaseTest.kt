package io.github.CyberTimon.RapidRAW

import org.junit.Assert.assertEquals
import org.junit.Test

class CardReleaseTest {
  @Test fun oneCardHasOneReleaseEvenWhenAPausedJobStillNeedsIt() {
    val progress = listOf(
      CardUse("CAMERA", "trip", true),
      CardUse("CAMERA", "paused", false),
      CardUse("WALK", "walk", true),
    )
    assertEquals(mapOf("WALK" to "walk"), releasedCards(progress))
    assertEquals(mapOf("WALK" to "walk", "CAMERA" to "trip"),
      releasedCards(progress.map { it.copy(verified = true) }))
  }
}
