package io.github.CyberTimon.RapidRAW

// One use per remaining original, including paused jobs and replacement grants.
internal data class CardUse(val volume: String, val job: String, val verified: Boolean)

internal fun releasedCards(uses: List<CardUse>): Map<String,String> =
  uses.groupBy { it.volume }.filterValues { files -> files.all { it.verified } }
    .mapValues { (_, files) -> files.first().job }
