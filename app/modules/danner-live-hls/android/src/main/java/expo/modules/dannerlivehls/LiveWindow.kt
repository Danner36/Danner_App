package expo.modules.dannerlivehls

import java.net.URL

/** One upstream segment: its absolute [url] and the tag lines written before it. */
internal class LiveSegment(val upstreamSequence: Long, val url: String, val tags: List<String>)

/** A plain live playlist, or null from [parseLivePlaylist] when the relay must pass it through. */
internal class LivePlaylist(val targetDuration: Int, val segments: List<LiveSegment>)

/**
 * Tags whose meaning depends on the provider's own numbering or on earlier lines. A playlist
 * with any of these is passed through instead of being renumbered.
 */
private val PASSTHROUGH_TAGS = listOf(
  "#EXT-X-ENDLIST",
  "#EXT-X-KEY",
  "#EXT-X-MAP",
  "#EXT-X-BYTERANGE",
  "#EXT-X-PART",
  "#EXT-X-SKIP",
  "#EXT-X-PLAYLIST-TYPE",
  "#EXT-X-I-FRAMES-ONLY",
  "#EXT-X-STREAM-INF",
)

private val SEGMENT_TAGS = listOf("#EXTINF", "#EXT-X-DISCONTINUITY", "#EXT-X-PROGRAM-DATE-TIME")

internal fun parseLivePlaylist(body: String, base: URL): LivePlaylist? {
  var target = 0
  var sequence = 0L
  val tags = ArrayList<String>()
  val segments = ArrayList<LiveSegment>()
  for (rawLine in playlistText(body).lines()) {
    val line = rawLine.trim()
    when {
      line.isEmpty() -> Unit
      PASSTHROUGH_TAGS.any { line.startsWith(it) } -> return null
      line.startsWith("#EXT-X-TARGETDURATION:") ->
        target = line.substringAfter(':').trim().toIntOrNull() ?: return null
      line.startsWith("#EXT-X-MEDIA-SEQUENCE:") ->
        sequence = line.substringAfter(':').trim().toLongOrNull() ?: return null
      line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE") -> Unit
      line.startsWith("#") -> if (SEGMENT_TAGS.any { line.startsWith(it) }) tags.add(line)
      else -> {
        val url = resolveUri(base, line) ?: return null
        segments.add(LiveSegment(sequence + segments.size, url, tags.toList()))
        tags.clear()
      }
    }
  }
  return if (target > 0 && segments.isNotEmpty()) LivePlaylist(target, segments) else null
}

/**
 * The live playlist the TV reads. The provider lists only about 12 seconds, skips segments,
 * repeats older lists from other hosts, and names segments that still answer 404, and a TV
 * stops on any of those. This keeps its own numbering, which only moves forward, and lists a
 * segment only after the relay has it.
 *
 * Not thread safe; the owner locks it.
 */
internal class LiveWindow {
  private class Pending(val segment: LiveSegment, val since: Long)
  private class Published(val segment: LiveSegment, val discontinuity: Boolean)

  private val pending = ArrayDeque<Pending>()
  private val published = ArrayDeque<Published>()
  private var targetDuration = 0
  private var firstSequence = 0L
  private var discontinuitySequence = 0L
  private var lastUpstream: Long? = null
  private var lastPublished: Long? = null
  private var advancedAt = 0L

  val publishedCount: Int
    get() = published.size

  /** Upstream URLs still waiting to be fetched, oldest first. */
  val pendingUrls: List<String>
    get() = pending.map { it.segment.url }

  /** Milliseconds since the provider last listed a new segment. */
  fun stalledFor(now: Long): Long = now - advancedAt

  fun merge(playlist: LivePlaylist, now: Long) {
    targetDuration = maxOf(targetDuration, playlist.targetDuration)
    val newest = playlist.segments.last().upstreamSequence
    val last = lastUpstream
    if (last != null && newest < last && now - advancedAt > RESTART_AFTER_MS) {
      // Nothing new for this long and still behind: the provider restarted its numbering.
      lastUpstream = null
      lastPublished = null
      forceDiscontinuity = published.isNotEmpty()
    }
    for (segment in playlist.segments) {
      val seen = lastUpstream
      if (seen != null && segment.upstreamSequence <= seen) {
        continue
      }
      pending.addLast(Pending(segment, now))
      lastUpstream = segment.upstreamSequence
      advancedAt = now
    }
  }

  private var forceDiscontinuity = false

  /** Publishes waiting segments in order, stopping at the first that is not [ready]. */
  fun publish(now: Long, ready: (String) -> Boolean) {
    while (pending.isNotEmpty()) {
      val next = pending.first()
      if (!ready(next.segment.url)) {
        if (now - next.since <= GIVE_UP_AFTER_MS) {
          return
        }
        pending.removeFirst()
        continue
      }
      pending.removeFirst()
      val previous = lastPublished
      val gap = previous != null && next.segment.upstreamSequence != previous + 1
      val named = next.segment.tags.any { it.startsWith(DISCONTINUITY) }
      published.addLast(Published(next.segment, gap || named || forceDiscontinuity))
      forceDiscontinuity = false
      lastPublished = next.segment.upstreamSequence
      while (published.size > WINDOW_SEGMENTS) {
        dropOldest()
      }
    }
  }

  /** Forgets everything listed so far; numbering continues. Used after polling was paused. */
  fun clear() {
    pending.clear()
    while (published.isNotEmpty()) {
      dropOldest()
    }
    lastUpstream = null
    lastPublished = null
    forceDiscontinuity = firstSequence > 0
  }

  private fun dropOldest() {
    if (published.removeFirst().discontinuity) {
      discontinuitySequence += 1
    }
    firstSequence += 1
  }

  fun render(path: (String) -> String): String {
    val builder = StringBuilder("#EXTM3U\n#EXT-X-VERSION:3\n")
    builder.append("#EXT-X-TARGETDURATION:").append(targetDuration).append('\n')
    builder.append("#EXT-X-MEDIA-SEQUENCE:").append(firstSequence).append('\n')
    if (discontinuitySequence > 0 || published.any { it.discontinuity }) {
      builder.append("#EXT-X-DISCONTINUITY-SEQUENCE:").append(discontinuitySequence).append('\n')
    }
    for (entry in published) {
      if (entry.discontinuity) {
        builder.append(DISCONTINUITY).append('\n')
      }
      for (tag in entry.segment.tags) {
        if (!tag.startsWith(DISCONTINUITY)) {
          builder.append(tag).append('\n')
        }
      }
      builder.append(path(entry.segment.url)).append('\n')
    }
    return builder.toString()
  }

  companion object {
    const val WINDOW_SEGMENTS = 8
    const val GIVE_UP_AFTER_MS = 10_000L
    const val RESTART_AFTER_MS = 25_000L
    private const val DISCONTINUITY = "#EXT-X-DISCONTINUITY"
  }
}
