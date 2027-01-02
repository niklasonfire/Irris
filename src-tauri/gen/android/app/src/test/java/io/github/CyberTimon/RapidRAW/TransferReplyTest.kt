package io.github.CyberTimon.RapidRAW

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class TransferReplyTest {
  @Test fun oversizedRepliesRemainUnconfirmedWithoutTrustingContentLength() {
    val response = "ä".repeat(4097)
    assertEquals(response,response.byteInputStream().transferReply(8194))
    try {
      response.byteInputStream().transferReply(8193)
      fail("unexpected confirmation")
    } catch (error: TransferError) {
      assertEquals("unconfirmed",error.reason)
    }
  }

  @Test fun redactedFingerprintsNeverReachDuplicateLookupEvenOnRetry() {
    val redacted = "device:42:false:1:123:800"
    val original = "device:42:true:1:123:800"
    assertEquals(false,mayCheckOriginal(redacted,false) { true })
    assertEquals(false,mayCheckOriginal(redacted,true) { true })
    assertEquals(false,mayCheckOriginal(original,false) { false })
    assertEquals(true,mayCheckOriginal(original,true) { error("must not reopen") })
    assertEquals(true,mayCheckOriginal("source:card",true) { error("must not reopen") })
  }
}
