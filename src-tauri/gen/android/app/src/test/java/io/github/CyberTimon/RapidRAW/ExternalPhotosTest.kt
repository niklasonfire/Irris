package io.github.CyberTimon.RapidRAW

import org.junit.Assert.assertEquals
import org.junit.Test

class ExternalPhotosTest {
  @Test fun anIndividualFileNeverReplacesItsLocalEdits() {
    assertEquals(EditSource.LOCAL, resolveEdits(false, "local", "old", null, true))
  }

  @Test fun openAMatchingFolderSidecarAndRefreshIfOnlyTheFolderChanged() {
    assertEquals(EditSource.FOLDER, resolveEdits(true, null, null, "desktop", true))
    assertEquals(EditSource.FOLDER, resolveEdits(true, "old", "old", "desktop", true))
    assertEquals(EditSource.LOCAL, resolveEdits(true, null, null, null, true))
  }

  @Test fun revokedWriteAccessLeavesEditsReadyToSaveWhenAccessReturns() {
    assertEquals(EditSource.LOCAL, resolveEdits(true, "local", "old", "old", true))
    assertEquals(EditSource.LOCAL, resolveEdits(true, "local", null, null, true))
  }

  @Test fun unrelatedInvalidOrRemovedEditsDoNotBecomeWritable() {
    assertEquals(EditSource.CONFLICT, resolveEdits(true, "local", "old", "desktop", true))
    assertEquals(EditSource.CONFLICT, resolveEdits(true, "local", null, "other", true))
    assertEquals(EditSource.CONFLICT, resolveEdits(true, "local", "old", null, true))
    assertEquals(EditSource.CONFLICT, resolveEdits(true, null, null, "invalid", false))
  }
}
