package expo.modules.dannerlivehls

import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveWindowTest {
  private val base = URL("https://media.test/live/index.m3u8")

  private fun body(first: Long, count: Int = 3) = buildString {
    append("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:$first\n")
    for (n in first until first + count) append("#EXTINF:4.000000,\nseg$n.txt\n")
  }

  /** One poll the way [LiveFeed] runs it, with [fetchMs] spent downloading each segment. */
  private fun LiveWindow.read(
    first: Long,
    now: Long,
    missing: Set<Long> = emptySet(),
    fetchMs: Long = 0,
  ) {
    merge(parseLivePlaylist(body(first), base)!!, now)
    var clock = now
    for (url in pendingUrls) {
      clock += fetchMs
      if (!settle(url, missing.none { url.endsWith("/seg$it.txt") }, clock)) return
    }
  }

  private fun LiveWindow.listed() = render { it.substringAfterLast('/') }.lines()
    .filter { it.startsWith("seg") }.map { it.removePrefix("seg").removeSuffix(".txt").toLong() }

  private fun LiveWindow.sequence() = render { it }.lines()
    .first { it.startsWith("#EXT-X-MEDIA-SEQUENCE:") }.substringAfter(':').toLong()

  @Test fun growsPastTheProvidersThreeSegments() {
    val window = LiveWindow()
    for (n in 0L..20L) window.read(100 + n, n * 4_000)
    assertEquals((115L..122L).toList(), window.listed())
    assertEquals(15L, window.sequence())
  }

  @Test fun ignoresAnOlderListFromAnotherHost() {
    val window = LiveWindow()
    window.read(2092, 0)
    window.read(2089, 1_000)
    assertEquals(listOf(2092L, 2093L, 2094L), window.listed())
    window.read(2093, 2_000)
    assertEquals(listOf(2092L, 2093L, 2094L, 2095L), window.listed())
    assertFalse(window.render { it }.contains("DISCONTINUITY"))
  }

  @Test fun holdsBackASegmentThatIsNotThereYet() {
    val window = LiveWindow()
    window.read(10, 0, missing = setOf(12))
    assertEquals(listOf(10L, 11L), window.listed())
    window.read(10, 1_000)
    assertEquals(listOf(10L, 11L, 12L), window.listed())
  }

  @Test fun givesUpOnAMissingSegmentAndMarksTheGap() {
    val window = LiveWindow()
    window.read(10, 0, missing = setOf(12))
    window.read(12, 11_000, missing = setOf(12))
    assertEquals(listOf(10L, 11L, 13L, 14L), window.listed())
    assertEquals(1, window.render { it }.lines().count { it == "#EXT-X-DISCONTINUITY" })
  }

  @Test fun listsEverySegmentOfASlowDownload() {
    val window = LiveWindow()
    window.read(10, 0, fetchMs = 11_000)
    assertEquals(listOf(10L, 11L, 12L), window.listed())
    assertFalse(window.render { it }.contains("DISCONTINUITY"))
  }

  @Test fun givingUpOnOneSegmentKeepsTheOnesBehindIt() {
    val window = LiveWindow()
    window.read(10, 0, missing = setOf(10))
    assertEquals(emptyList<Long>(), window.listed())
    window.read(10, 11_000, missing = setOf(10))
    assertEquals(listOf(11L, 12L), window.listed())
  }

  @Test fun countsDiscontinuitiesThatLeaveTheWindow() {
    val window = LiveWindow()
    window.read(10, 0)
    window.read(20, 1_000)
    assertTrue(window.render { it }.contains("#EXT-X-DISCONTINUITY-SEQUENCE:0"))
    for (n in 21L..30L) window.read(n, n * 1_000)
    val text = window.render { it }
    assertTrue(text.contains("#EXT-X-DISCONTINUITY-SEQUENCE:1"))
    assertFalse(text.lines().contains("#EXT-X-DISCONTINUITY"))
  }

  @Test fun followsAProviderRestartWithoutMovingBackwards() {
    val window = LiveWindow()
    window.read(500, 0)
    window.read(1, 5_000)
    assertEquals(listOf(500L, 501L, 502L), window.listed())
    window.read(3, 30_000)
    assertEquals(listOf(500L, 501L, 502L, 3L, 4L, 5L), window.listed())
    assertEquals(0L, window.sequence())
  }

  @Test fun clearKeepsNumberingMovingForward() {
    val window = LiveWindow()
    window.read(10, 0)
    window.clear()
    window.read(50, 200_000)
    assertEquals(3L, window.sequence())
    assertEquals(listOf(50L, 51L, 52L), window.listed())
  }

  @Test fun passesThroughPlaylistsItCannotRenumber() {
    for (tag in listOf("#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-MAP:URI=\"i.mp4\"", "#EXT-X-KEY:METHOD=AES-128,URI=\"k\"")) {
      assertNull(parseLivePlaylist(body(1) + tag + "\n", base))
    }
  }

  @Test fun endsOnlyAfterTheProviderKeepsSayingSo() {
    val ended = parseLivePlaylist(body(10) + "#EXT-X-ENDLIST\n", base)!!
    assertTrue(ended.ended)
    val window = LiveWindow()
    window.read(10, 0)
    window.merge(ended, 5_000)
    assertFalse(window.end(5_000))
    window.read(11, 8_000)
    assertFalse("the game went on", window.end(21_000))
    assertFalse(window.render { it }.contains("ENDLIST"))
    assertTrue(window.end(29_000))
    assertTrue(window.render { it }.endsWith("seg13.txt\n#EXT-X-ENDLIST\n"))
  }

  @Test fun anEmptyListIsAFailedRead() {
    assertThrows(UpstreamException::class.java) { parseLivePlaylist(body(1, count = 0), base) }
  }
}
