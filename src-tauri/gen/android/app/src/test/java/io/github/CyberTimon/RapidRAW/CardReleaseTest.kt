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

  @Test fun mediaStoreAndDocumentGrantsShareOneReleaseDecision() {
    val staged = CardUse("1234-ABCD", "folder", true)
    val paused = CardUse("1234-abcd", "device", false)
    assertEquals(emptyMap<String,String>(), releasedCards(listOf(staged,paused)))
    assertEquals(emptyMap<String,String>(), releasedCards(listOf(staged,paused.copy(volume=null))))
    assertEquals(mapOf("1234-ABCD" to "folder"),
      releasedCards(listOf(staged,paused.copy(volume=null,verified=true))))
  }
}
