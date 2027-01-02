package io.github.CyberTimon.RapidRAW

// One use per remaining original, including paused jobs and replacement grants.
internal data class CardUse(val volume: String?, val job: String, val verified: Boolean)

internal fun releasedCards(uses: List<CardUse>): Map<String,String> {
  // A paused or failed MediaStore read with unknown volume might still
  // require any mounted card. Never post a synthetic release for it.
  if (uses.any { it.volume == null && !it.verified }) return emptyMap()
  return uses.filter { it.volume != null }.groupBy { it.volume!!.uppercase() }
    .filterValues { files -> files.all { it.verified } }
    .mapValues { (_, files) -> files.first().job }
}
