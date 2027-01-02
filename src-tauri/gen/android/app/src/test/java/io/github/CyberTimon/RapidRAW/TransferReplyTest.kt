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
}
