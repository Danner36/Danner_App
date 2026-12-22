package expo.modules.dannerlivehls

import java.net.URL

/** One upstream segment: its absolute [url] and the tag lines written before it. */
internal class LiveSegment(val upstreamSequence: Long, val url: String, val tags: List<String>)

/** [ended] when the provider says that no more segments follow. */
internal class LivePlaylist(
  val targetDuration: Int,
  val segments: List<LiveSegment>,
  val ended: Boolean,
)

/**
 * Tags whose meaning depends on the provider's own numbering or on earlier lines. A playlist
 * with any of these is passed through instead of being renumbered.
 */
private val PASSTHROUGH_TAGS = listOf(
  "#EXT-X-KEY",
  "#EXT-X-MAP",
  "#EXT-X-BYTERANGE",
  "#EXT-X-PART",
  "#EXT-X-SKIP",
  "#EXT-X-PLAYLIST-TYPE",
  "#EXT-X-I-FRAMES-ONLY",
  "#EXT-X-STREAM-INF",
)

private const val ENDLIST = "#EXT-X-ENDLIST"

private val SEGMENT_TAGS = listOf("#EXTINF", "#EXT-X-DISCONTINUITY", "#EXT-X-PROGRAM-DATE-TIME")

/**
 * A plain live playlist, or null for one the relay cannot renumber. A list with no segments is
 * a failed read, since a provider answers one now and then between good lists.
 */
internal fun parseLivePlaylist(body: String, base: URL): LivePlaylist? {
  var target = 0
  var sequence = 0L
  var ended = false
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
      line.startsWith(ENDLIST) -> ended = true
      line.startsWith("#") -> if (SEGMENT_TAGS.any { line.startsWith(it) }) tags.add(line)
      else -> {
        val url = resolveUri(base, line) ?: return null
        segments.add(LiveSegment(sequence + segments.size, url, tags.toList()))
        tags.clear()
      }
    }
  }
  if (segments.isEmpty()) {
    throw UpstreamException("the live playlist lists no segments")
  }
  return if (target > 0) LivePlaylist(target, segments, ended) else null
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

  /** The game is over: the list closes with the end marker, and the TV stops after it. */
  var ended = false
    private set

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

  /**
   * Takes the result of fetching [url], the oldest waiting segment, and lists it when it is
   * [ready]. Only that segment is judged: the ones behind it have not been tried yet, and on a
   * slow connection they are older than [GIVE_UP_AFTER_MS] before their turn comes.
   *
   * False means [url] is still waiting, so nothing after it can be listed yet.
   */
  fun settle(url: String, ready: Boolean, now: Long): Boolean {
    val next = pending.firstOrNull()?.takeIf { it.segment.url == url } ?: return false
    if (!ready && now - next.since <= GIVE_UP_AFTER_MS) {
      return false
    }
    pending.removeFirst()
    if (!ready) {
      return true
    }
    val previous = lastPublished
    val gap = previous != null && next.segment.upstreamSequence != previous + 1
    val named = next.segment.tags.any { it.startsWith(DISCONTINUITY) }
    published.addLast(Published(next.segment, gap || named || forceDiscontinuity))
    forceDiscontinuity = false
    lastPublished = next.segment.upstreamSequence
    while (published.size > WINDOW_SEGMENTS) {
      dropOldest()
    }
    return true
  }

  /**
   * Called when the provider's list says it ended. True once that has held for
   * [END_AFTER_MS] with every segment listed, because one host can say so in the middle of a
   * game that goes on at another.
   */
  fun end(now: Long): Boolean {
    ended = pending.isEmpty() && published.isNotEmpty() && stalledFor(now) > END_AFTER_MS
    return ended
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
    if (ended) {
      builder.append(ENDLIST).append('\n')
    }
    return builder.toString()
  }

  companion object {
    const val WINDOW_SEGMENTS = 8
    const val GIVE_UP_AFTER_MS = 10_000L
    const val RESTART_AFTER_MS = 25_000L
    const val END_AFTER_MS = 20_000L
    private const val DISCONTINUITY = "#EXT-X-DISCONTINUITY"
  }
}
