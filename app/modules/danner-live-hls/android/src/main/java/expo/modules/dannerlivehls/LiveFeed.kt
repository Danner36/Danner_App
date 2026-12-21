package expo.modules.dannerlivehls

import android.os.SystemClock
import android.util.Log
import java.net.URL

/**
 * Follows one HLS session's live playlist in the background and answers the receiver from a
 * [LiveWindow]. It starts with the session, so segments build up while the user picks a TV.
 *
 * It stays on one variant URL, because the provider's hosts disagree about the live edge and
 * switching between them on every read moves the playlist backwards. The source is walked
 * again only when that URL fails or stops advancing.
 */
internal class LiveFeed(
  private val isCurrent: () -> Boolean,
  private val resolveVariant: () -> String?,
  private val fetch: (String) -> FetchedText,
  private val prefetch: (String) -> Unit,
  private val obtain: (String) -> Boolean,
  private val path: (String) -> String,
) {
  private val monitor = Object()
  private val window = LiveWindow()
  private var passthrough = false
  private var requestedAt = SystemClock.elapsedRealtime()
  private var worker: Thread? = null

  fun start() {
    synchronized(monitor) {
      if (worker == null && !passthrough) {
        worker = Thread({ follow() }, "danner-relay-live").apply {
          isDaemon = true
          start()
        }
      }
    }
  }

  /** The playlist for the receiver, or null when this stream has to be passed through. */
  fun playlist(): String? {
    val started = SystemClock.elapsedRealtime()
    synchronized(monitor) {
      requestedAt = started
      start()
      while (!passthrough) {
        val waited = SystemClock.elapsedRealtime() - started
        val count = window.publishedCount
        if (count >= START_SEGMENTS || (count > 0 && waited >= START_WAIT_MS)) {
          return window.render(path)
        }
        if (waited >= START_TIMEOUT_MS) {
          throw UpstreamException("no live segment is ready")
        }
        monitor.wait(POLL_MS)
      }
      return null
    }
  }

  private fun follow() {
    var variant: String? = null
    var walkedAt = 0L
    try {
      while (isCurrent() && !idle()) {
        try {
          val now = SystemClock.elapsedRealtime()
          val stalled = synchronized(monitor) { window.stalledFor(now) } > REWALK_AFTER_MS
          if (variant == null || (stalled && now - walkedAt > REWALK_AFTER_MS)) {
            walkedAt = now
            variant = resolveVariant()
          }
          val live = variant?.let { url -> fetch(url).let { parseLivePlaylist(it.body, it.finalUrl) } }
          if (live == null) {
            synchronized(monitor) {
              passthrough = true
              monitor.notifyAll()
            }
            return
          }
          advance(live)
        } catch (error: Exception) {
          Log.w(RELAY_TAG, "live feed read failed: ${error.message}")
          variant = null
        }
        Thread.sleep(POLL_MS)
      }
    } catch (_: InterruptedException) {
    } catch (error: Throwable) {
      Log.w(RELAY_TAG, "live feed stopped: $error")
    } finally {
      synchronized(monitor) {
        window.clear()
        worker = null
      }
    }
  }

  private fun advance(live: LivePlaylist) {
    val waiting = synchronized(monitor) {
      window.merge(live, SystemClock.elapsedRealtime())
      window.pendingUrls
    }
    waiting.forEach(prefetch)
    // Downloads happen outside the lock, so the receiver's reads never wait on them.
    for (url in waiting) {
      val ready = obtain(url)
      synchronized(monitor) {
        window.publish(SystemClock.elapsedRealtime()) { it == url && ready }
        monitor.notifyAll()
      }
      if (!ready) {
        return
      }
    }
  }

  private fun idle(): Boolean = synchronized(monitor) {
    SystemClock.elapsedRealtime() - requestedAt > IDLE_MS
  }

  private companion object {
    const val POLL_MS = 1_000L
    const val START_SEGMENTS = 3
    const val START_WAIT_MS = 6_000L
    const val START_TIMEOUT_MS = 15_000L
    const val REWALK_AFTER_MS = 12_000L

    /** Longer than picking a TV takes; a paused feed starts again on the next read. */
    const val IDLE_MS = 120_000L
  }
}
