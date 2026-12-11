package org.flashdrop.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeLogicTest {
    private val origin = "https://appassets.androidplatform.net"

    @Test fun safeNameStripsFoldersAndReservedCharacters() {
        assertEquals("passwd", NativeLogic.safeName("../../etc/passwd"))
        assertEquals("a_b_c.txt", NativeLogic.safeName("a<b>c.txt"))
        assertEquals("evil.exe", NativeLogic.safeName("C:\\temp\\evil.exe"))
    }

    @Test fun safeNameHandlesEmptyHiddenAndLong() {
        assertEquals("FlashDrop-file", NativeLogic.safeName(""))
        assertEquals("FlashDrop-file", NativeLogic.safeName("..."))
        assertEquals("secret", NativeLogic.safeName(".secret"))
        assertEquals(180, NativeLogic.safeName("x".repeat(500)).length)
    }

    @Test fun pairingLinkIsMappedToBundledApp() {
        val u = NativeLogic.mapIncomingLink("https", NativeLogic.PAGES_HOST, "/FlashDrop/", null, "join=abc", origin)
        assertEquals("$origin/FlashDrop/#join=abc", u)
        val v = NativeLogic.mapIncomingLink("https", NativeLogic.PAGES_HOST, "/FlashDrop/index.html", "a=1", "x", origin)
        assertEquals("$origin/FlashDrop/index.html?a=1#x", v)
    }

    @Test fun otherLinksAreRejected() {
        assertNull(NativeLogic.mapIncomingLink("http", NativeLogic.PAGES_HOST, "/FlashDrop/", null, null, origin))
        assertNull(NativeLogic.mapIncomingLink("https", "evil.example", "/FlashDrop/", null, null, origin))
        assertNull(NativeLogic.mapIncomingLink("https", NativeLogic.PAGES_HOST, "/Other/", null, null, origin))
        assertNull(NativeLogic.mapIncomingLink("https", NativeLogic.PAGES_HOST, "/FlashDrop/../x", null, null, origin))
        assertNull(NativeLogic.mapIncomingLink("https", NativeLogic.PAGES_HOST, null, null, null, origin))
        assertNull(NativeLogic.mapIncomingLink(null, null, null, null, null, origin))
    }

    @Test fun percentIsClamped() {
        assertEquals(0, NativeLogic.clampPercent(-5))
        assertEquals(100, NativeLogic.clampPercent(250))
        assertTrue(NativeLogic.clampPercent(42) == 42)
    }

    @Test fun pathSegmentsCannotEscapeOrNameDevices() {
        for (bad in listOf("", ".", "..", "a/b", "a\\b", "C:x", "con", "NUL.txt", "com1", "x.", "x ", "a*b", "x".repeat(181))) {
            assertTrue("$bad must be rejected", !NativeLogic.validSegment(bad))
        }
        for (ok in listOf("photo.jpg", "My file (1).txt", "com10", "console.log")) {
            assertTrue("$ok must be accepted", NativeLogic.validSegment(ok))
        }
    }

    @Test
    fun sharedUrisMustBeForeignContentUris() {
        val own = "org.flashdrop.app"
        assertTrue(NativeLogic.isShareable("content", "media", own))
        assertTrue(!NativeLogic.isShareable("file", "", own))
        assertTrue(!NativeLogic.isShareable("content", "$own.files", own))
        assertTrue(!NativeLogic.isShareable("content", "0@$own", own))
    }
}
