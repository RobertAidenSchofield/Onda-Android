package com.robertschofield.aether.engine

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.TransferListener
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.LoadingInfo
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.source.BaseMediaSource
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleQueue
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.SinglePeriodTimeline
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator
import org.json.JSONObject
import java.io.IOException
import java.nio.ByteBuffer

/** One stream for the engine: where it is, how to ask for it, whether it is live. */
data class EngineRequest(val url: String, val headers: Map<String, String>, val isLive: Boolean)

/** What the session sets for an engine stream. */
data class EngineSourceSettings(
    /** How far ahead of the playhead the reader keeps Media3 fed. */
    val readAheadUs: Long,
    /** How long a connection may take to answer before it counts as failed. */
    val openTimeoutMs: Long = 20_000,
    /** Reconnects a live stream may make inside the engine before its error reaches the player. */
    val reconnectAttempts: Int = 6,
    /** Open a second connection when the first goes silent (`SourceWarning.silent`), and switch to it. */
    val standbyReconnect: Boolean = true,
)

/** What the engine reports about a live source; called on the main thread. */
interface EngineSourceListener {
    fun onSourceWarning(silent: Boolean, bufferedSeconds: Double) {}
    fun onSourceRecovered() {}
    fun onStandbyOpened() {}
    fun onReconnecting(attempt: Int, of: Int) {}
    fun onReconnected(viaStandby: Boolean) {}
}

/** What the player is doing, written by the session on the main thread and read by the engine's reader. */
class HostState {
    /** Playing or buffering towards play: the engine should be delivering. */
    @Volatile var expectingProgress = false

    /** The playback speed, which a live cushion changes. */
    @Volatile var rate = 1f
}

/**
 * Plays a URL through Onda Engine: the shared Swift core opens and reads the
 * source (FFmpeg, with its live reconnects) and folds timestamp seams and
 * wraps into one continuous timeline, the job it does on Apple platforms;
 * Media3's renderers decode, sync and draw what it reads, as SystemRenderer
 * does there.
 *
 * A live source is watched by the core's [SourceMonitor]: a connection that
 * goes quiet opens a standby, and a connection that is lost (it failed, it
 * ended, or it stayed silent with nothing left to play) is replaced, spliced
 * in at a keyframe while the player keeps running (see [SpliceGate]). Its
 * error reaches the player only once the reconnect budget is spent.
 *
 * Tracks Android can't decode from the engine's packets (TrueHD, subtitles
 * for now) aren't offered. A source with no playable video or audio fails to
 * prepare, and the session falls back to Media3's own path.
 */
@OptIn(UnstableApi::class)
class AetherEngineMediaSource(
    private val mediaItem: MediaItem,
    private val request: EngineRequest,
    private val settings: EngineSourceSettings,
    private val monitor: SourceMonitor?,
    private val host: HostState,
    private val listener: EngineSourceListener?,
) : BaseMediaSource() {
    private var primary: EngineConnection? = null
    private var source: EngineInfo? = null
    @Volatile private var openError: IOException? = null
    @Volatile private var released = false

    override fun getMediaItem() = mediaItem

    override fun prepareSourceInternal(mediaTransferListener: TransferListener?) {
        released = false
        val playback = Handler(Util.getCurrentOrMainLooper())
        val connection = EngineConnection.open(request)
        primary = connection
        // Opening waits on the network; Media3's playback thread mustn't. The
        // wait is polled, so releasing (a channel change) never waits it out.
        Thread({
            val answer = connection.awaitOpen(settings.openTimeoutMs) { released }
            if (released) return@Thread
            val info = connection.info()
            playback.post {
                if (released) return@post
                when {
                    answer == AetherEngineNative.OPENING -> openError = EngineOpenException("no answer in ${settings.openTimeoutMs / 1000} s")
                    info.error != null -> openError = EngineOpenException(info.error)
                    info.playable.isEmpty() -> openError = EngineOpenException("no track Android can play")
                    else -> {
                        Log.i(TAG, "Opened ${info.format}: ${info.playable.joinToString { "${it.stream}:${it.baseFormat.sampleMimeType}" }}, duration ${info.durationUs ?: "live"}")
                        source = info
                        val durationUs = info.durationUs ?: C.TIME_UNSET
                        refreshSourceInfo(SinglePeriodTimeline(durationUs, !request.isLive && info.seekable, request.isLive, false, null, mediaItem))
                    }
                }
            }
        }, "engine.open").start()
    }

    override fun maybeThrowSourceInfoRefreshError() {
        openError?.let { throw it }
    }

    override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod {
        val connection = checkNotNull(primary) { "the source was already handed to a period" }
        primary = null // the period owns it now, and every connection after it
        return EnginePeriod(request, connection, source!!, allocator, settings, monitor, host, listener)
    }

    override fun releasePeriod(mediaPeriod: MediaPeriod) {
        (mediaPeriod as EnginePeriod).release()
    }

    override fun releaseSourceInternal() {
        released = true // the opener polls it and ends by itself
        primary?.close()
        primary = null
        source = null
    }

    private companion object {
        const val TAG = "AetherEngine"
    }
}

/** One open connection to a source, through the shared core's demuxer. */
internal class EngineConnection private constructor(val handle: Long) : ConnectionHandle {
    @Volatile private var closed = false

    /** Waits until it answers, [timeoutMs] passes or [cancelled] says stop: the last answer. */
    fun awaitOpen(timeoutMs: Long, cancelled: () -> Boolean = { false }): Int {
        val deadline = SystemClock.elapsedRealtime() + timeoutMs
        var answer = AetherEngineNative.OPENING
        while (answer == AetherEngineNative.OPENING && !cancelled() && SystemClock.elapsedRealtime() < deadline) {
            answer = AetherEngineNative.awaitOpen(handle, POLL_MS)
        }
        return answer
    }

    /** Has it answered? Without waiting. */
    fun poll(): Int = AetherEngineNative.awaitOpen(handle, 0)

    override fun pollOpen(): OpenStatus = when (poll()) {
        AetherEngineNative.OPENED -> OpenStatus.OPENED
        AetherEngineNative.OPENING -> OpenStatus.OPENING
        else -> OpenStatus.FAILED
    }

    override fun failure(): ConnectionFailure {
        val i = info()
        return ConnectionFailure(message = i.error, httpFailure = i.httpFailure)
    }

    fun info(): EngineInfo = EngineInfo.parse(String(AetherEngineNative.info(handle)))

    fun select(streams: Collection<Int>) = AetherEngineNative.select(handle, streams.toIntArray())

    fun read(buffer: ByteBuffer, meta: LongArray, timeoutMs: Int) = AetherEngineNative.read(handle, buffer, meta, timeoutMs)

    fun seek(timeUs: Long) = AetherEngineNative.seek(handle, timeUs)

    /** [out] = [seconds without a byte, bytes delivered]. */
    fun health(out: DoubleArray) = AetherEngineNative.health(handle, out)

    override fun close() {
        if (closed) return
        closed = true
        AetherEngineNative.close(handle)
    }

    companion object {
        private const val POLL_MS = 200

        fun open(request: EngineRequest) = EngineConnection(
            AetherEngineNative.open(request.url.toByteArray(), JSONObject(request.headers).toString().toByteArray(), request.isLive),
        )
    }
}

/**
 * The single period: a reader thread moves the engine's packets into Media3's
 * sample queues, a read-ahead's worth ahead of the playhead; the renderers
 * read from there. For a live source the reader also watches the connection
 * and replaces it when it is lost (see [AetherEngineMediaSource]).
 */
@OptIn(UnstableApi::class)
private class EnginePeriod(
    private val request: EngineRequest,
    primary: EngineConnection,
    private val info: EngineInfo,
    private val allocator: Allocator,
    private val settings: EngineSourceSettings,
    private val monitor: SourceMonitor?,
    private val host: HostState,
    private val listener: EngineSourceListener?,
) : MediaPeriod {
    private val isLive = request.isLive
    private val groups = info.playable.map { track ->
        // ADTS AAC's format is completed by its first packet; declare what's known.
        TrackGroup(track.stream.toString(), track.format ?: track.baseFormat)
    }
    private val queues = mutableMapOf<Int, SampleQueue>()
    /** The format each queue was last told, per period stream: a new connection may change it. */
    private val declared = mutableMapOf<Int, Format>()
    private val started = mutableSetOf<Int>()
    /** The period streams Media3 has selected now; the reader feeds only these. */
    @Volatile private var active = emptySet<Int>()
    private val writeLock = Object()
    @Volatile private var released = false
    @Volatile private var ended = false
    @Volatile private var failure: IOException? = null
    @Volatile private var playheadUs = 0L
    @Volatile private var seekGeneration = 0
    @Volatile private var seekTargetUs = 0L
    private var reader: Thread? = null
    private val main = Handler(Looper.getMainLooper())

    /** One connection's reading: its tracks, which period stream each feeds, and where its packets land. */
    private class Leg(val connection: EngineConnection, val info: EngineInfo, val toPeriod: Map<Int, Int>, val gate: SpliceGate) {
        val tracks = info.playable.associateBy { it.stream }
    }

    // The reader thread's own state from here on (the first leg is set before it starts).
    @Volatile private var leg: Leg? = Leg(
        primary,
        info,
        info.playable.associate { it.stream to it.stream },
        if (!isLive && info.startUs != AetherEngineNative.NO_TIMESTAMP) {
            SpliceGate.file(info.startUs)
        } else {
            SpliceGate.firstLive(hasVideo = info.playable.any { it.isVideo })
        },
    )
    /** The end of the latest sample queued, on the period's timeline: where a spliced connection lands. */
    private var lastPlacedUs = 0L
    private val health = DoubleArray(2)
    private var nextWarnedLog = 0L

    private val failover = LiveFailoverController(
        reconnectAttempts = settings.reconnectAttempts,
        openTimeoutMs = settings.openTimeoutMs,
        standbyReconnect = settings.standbyReconnect,
        clock = SystemClock::elapsedRealtime,
        openConnection = { EngineConnection.open(request) },
        onRetireCurrent = {
            leg?.connection?.close()
            leg = null
        },
        onAdopt = { handle, viaStandby -> adoptConnection(handle as EngineConnection, viaStandby) },
        onResetMonitor = { monitor?.reset() },
        onWarning = { silent, bufferedSeconds -> post { onSourceWarning(silent, bufferedSeconds) } },
        onRecovered = { post { onSourceRecovered() } },
        onStandbyOpened = { post { onStandbyOpened() } },
        onReconnecting = { attempt, of -> post { onReconnecting(attempt, of) } },
        onReconnected = { viaStandby -> post { onReconnected(viaStandby) } },
        onFatalFailure = { reason ->
            failure = IOException(reason)
            ended = true
        },
        log = { Log.i(TAG, it) },
    )

    override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) {
        callback.onPrepared(this)
    }

    override fun maybeThrowPrepareError() {
        failure?.let { throw it }
    }

    override fun getTrackGroups() = TrackGroupArray(*groups.toTypedArray())

    override fun selectTracks(
        selections: Array<out ExoTrackSelection?>,
        mayRetainStreamFlags: BooleanArray,
        streams: Array<SampleStream?>,
        streamResetFlags: BooleanArray,
        positionUs: Long,
    ): Long {
        val added = mutableListOf<Int>()
        synchronized(writeLock) {
            for (index in selections.indices) {
                val selection = selections[index]
                if (streams[index] != null && (selection == null || !mayRetainStreamFlags[index])) streams[index] = null
                if (selection != null && streams[index] == null) {
                    val track = info.playable[groups.indexOf(selection.trackGroup)]
                    val queue = queues.getOrPut(track.stream) {
                        added += track.stream
                        SampleQueue.createWithoutDrm(allocator)
                    }
                    streams[index] = EngineStream(queue)
                    streamResetFlags[index] = true
                }
            }
            // A track no longer selected stops counting towards what's buffered:
            // nothing reads its queue, so its samples would only pile up.
            val selected = streams.filterIsInstance<EngineStream>().map { it.queue }.toSet()
            active = queues.filterValues { it in selected }.keys.toSet()
            for ((stream, queue) in queues) {
                if (stream in active) continue
                queue.reset() // forgets its format too: declared again if chosen again
                declared.remove(stream)
                started.remove(stream)
            }
        }
        val current = leg
        if (reader == null) {
            current?.connection?.select(queues.keys)
            if (positionUs > 0 && !isLive) {
                playheadUs = positionUs
                seekTargetUs = positionUs
                seekEngine(positionUs)
            }
            reader = Thread(::readLoop, "engine.reader").apply { start() }
        } else if (added.isNotEmpty() && current != null) {
            // Chosen mid-play: the running read picks it up from here.
            val fromPeriod = current.toPeriod.entries.associate { (theirs, period) -> period to theirs }
            current.connection.select(added.mapNotNull { fromPeriod[it] })
        }
        return positionUs
    }

    private fun readLoop() {
        var buffer = ByteBuffer.allocateDirect(1 shl 20)
        var bytes = ByteArray(buffer.capacity())
        val meta = LongArray(5)
        var nextTick = 0L
        while (!released) {
            val now = SystemClock.elapsedRealtime()
            if (isLive && now >= nextTick) {
                nextTick = now + TICK_MS
                runCatching { tick(now) }.onFailure { Log.w(TAG, "Live watch failed", it) }
            }
            val current = leg
            if (current == null || ended) {
                Thread.sleep(20)
                continue
            }
            // Stay a read-ahead's worth ahead of the playhead; the engine's own
            // channel holds the next stretch meanwhile. Nothing buffered is
            // Long.MIN_VALUE, which mustn't meet the subtraction: less a playhead
            // past zero (a resume) it wraps to "far ahead", and the reader would
            // wait for good.
            val buffered = bufferedUs()
            if (buffered != Long.MIN_VALUE && buffered - playheadUs > settings.readAheadUs) {
                Thread.sleep(20)
                continue
            }
            val gen = seekGeneration
            val size = current.connection.read(buffer, meta, READ_WAIT_MS)
            when {
                size >= 0 -> synchronized(writeLock) {
                    if (gen == seekGeneration) deliver(current, buffer, bytes, size, meta)
                }
                size == AetherEngineNative.READ_BUFFER_TOO_SMALL -> {
                    buffer = ByteBuffer.allocateDirect(meta[0].toInt() + 4096)
                    bytes = ByteArray(buffer.capacity())
                }
                size == AetherEngineNative.READ_ENDED -> if (isLive) {
                    // A live channel has no end: its connection closed.
                    lose(current, "the provider ended the stream")
                } else {
                    synchronized(writeLock) {
                        if (gen == seekGeneration) ended = true
                    }
                }
                size == AetherEngineNative.READ_FAILED -> {
                    val err = current.connection.failure()
                    if (isLive) {
                        lose(current, err.message ?: "it stopped reading", err)
                    } else {
                        failure = IOException("Onda Engine stopped reading${err.message?.let { ": $it" } ?: ""}")
                        ended = true
                    }
                }
            }
        }
    }

    private fun deliver(leg: Leg, buffer: ByteBuffer, bytes: ByteArray, size: Int, meta: LongArray) {
        val connectionStream = meta[0].toInt()
        val stream = leg.toPeriod[connectionStream] ?: return
        if (stream !in active) return
        val queue = queues[stream] ?: return
        val track = leg.tracks[connectionStream] ?: return
        val time = if (meta[1] != AetherEngineNative.NO_TIMESTAMP) meta[1] else meta[2]
        if (time == AetherEngineNative.NO_TIMESTAMP) return
        val flagsMeta = meta[3]
        val isKeyframe = (flagsMeta and AetherEngineNative.FLAG_KEYFRAME) != 0L
        val isDiscontinuity = (flagsMeta and AetherEngineNative.FLAG_DISCONTINUITY) != 0L
        if (isLive && isDiscontinuity && leg.gate.placing) {
            Log.i(TAG, "Live seam/replay detected; re-arming keyframe gate at ${lastPlacedUs / 1000} ms")
            leg.gate.resync(landAtUs = lastPlacedUs + 1)
        }
        val placed = leg.gate.place(time, track.isVideo, isKeyframe) ?: return
        if (shouldDropPreTargetPacket(isLive = isLive, isVideo = track.isVideo, placedUs = placed, durationUs = meta[4], seekTargetUs = seekTargetUs)) {
            return
        }
        buffer.clear()
        buffer.get(bytes, 0, size)
        val (sample, length) = track.sample(bytes, size)
        val format = track.format ?: return
        // A new connection may carry a new config (a reconnect landing on another
        // encoder): Media3 reconfigures the decoder on a format change.
        if (declared[stream] != format) {
            queue.format(format)
            declared[stream] = format
        }
        queue.sampleData(ParsableByteArray(sample, length), length)
        val flags = if (isKeyframe || !track.isVideo) C.BUFFER_FLAG_KEY_FRAME else 0
        // Once per track (and per seek): which tracks are flowing, and whether video has reached a keyframe,
        // which Media3 waits for before it plays.
        if (flags != 0 && started.add(stream)) {
            Log.i(TAG, "Stream $stream started: ${format.sampleMimeType} at ${placed / 1000} ms")
        }
        queue.sampleMetadata(placed, flags, length, 0, null)
        lastPlacedUs = maxOf(lastPlacedUs, placed + meta[4].coerceAtLeast(0))
        failover.onSampleDelivered(isVideo = track.isVideo)
    }

    // MARK: Live watch (reader thread)

    /**
     * Twice a second for a live source: report to the monitor, act on its
     * verdict, and delegate standby/starvation/reconnect to [LiveFailoverController].
     */
    private fun tick(now: Long) {
        val current = leg
        val aheadUs = bufferedUs().let { if (it == Long.MIN_VALUE) 0L else (it - playheadUs).coerceAtLeast(0) }
        var silence = 0.0
        var hasActiveVideo = false
        if (current != null) {
            current.connection.health(health)
            silence = health[0]
            monitor?.let { watch(it, now, current, silence, aheadUs) }
            // While warned, what the connection is doing, every few seconds: a report says how it went.
            if (failover.warning && now >= nextWarnedLog) {
                nextWarnedLog = now + WARNED_LOG_MS
                Log.d(TAG, "Warned: silent %.1f s, %d ms ahead, %.0f bytes delivered".format(silence, aheadUs / 1000, health[1]))
            }
            hasActiveVideo = current.tracks.values.any { it.isVideo && current.toPeriod[it.stream] in active }
        }
        failover.tick(
            hasCurrentLeg = current != null,
            hasDeliveredAny = lastPlacedUs > 0,
            hasActiveVideo = hasActiveVideo,
            aheadUs = aheadUs,
            silenceSeconds = silence,
        )
    }

    private fun watch(monitor: SourceMonitor, now: Long, current: Leg, silence: Double, aheadUs: Long) {
        val verdict = monitor.observe(
            nowSeconds = now / 1000.0,
            expectingProgress = host.expectingProgress && !ended,
            ioSilence = silence,
            bufferedAhead = aheadUs / 1e6,
            feedEdge = lastPlacedUs / 1e6,
            playoutRate = host.rate.toDouble(),
            segmented = current.info.isSegmented,
        )
        if (verdict == AetherEngineNative.MONITOR_SILENT || verdict == AetherEngineNative.MONITOR_SLOW) {
            val silent = verdict == AetherEngineNative.MONITOR_SILENT
            Log.w(TAG, "Source warning: ${if (silent) "silent %.1f s".format(silence) else "slower than real time"}, ${aheadUs / 1000} ms buffered")
        }
        failover.onMonitorVerdict(verdict, aheadUs / 1e6)
    }

    /** [lost] is gone: switch to the standby if one is ready, else reconnect on the budget. */
    private fun lose(lost: Leg, reason: String, failure: ConnectionFailure = ConnectionFailure()) {
        if (leg !== lost) return
        failover.onConnectionLost(reason, failure)
    }

    /** Splices [connection] in after what is queued; Media3 plays on as though nothing happened. */
    private fun adoptConnection(connection: EngineConnection, viaStandby: Boolean): AdoptResult {
        val fresh = connection.info()
        val needed = info.playable.filter { it.stream in active }
        val match = if (fresh.error == null) matchTracks(needed.map { it.key }, fresh.playable.map { it.key }) else null
        if (match == null) {
            return if (fresh.error != null) {
                AdoptResult.TransientFailure(ConnectionFailure(fresh.error, fresh.httpFailure))
            } else {
                AdoptResult.FormatChanged
            }
        }
        connection.select(match.values)
        leg = Leg(
            connection,
            fresh,
            match.entries.associate { (period, theirs) -> theirs to period },
            SpliceGate.spliced(landAtUs = lastPlacedUs + 1, hasVideo = needed.any { it.isVideo }),
        )
        Log.i(TAG, "Reconnected${if (viaStandby) " on the standby connection" else ""}; splicing at ${lastPlacedUs / 1000} ms")
        return AdoptResult.Adopted
    }

    private fun post(event: EngineSourceListener.() -> Unit) {
        val listener = listener ?: return
        main.post { if (!released) listener.event() }
    }

    // MARK: Media3

    /** How far every active track is buffered; returns [Long.MIN_VALUE] until all active tracks have data. */
    private fun bufferedUs(): Long = synchronized(writeLock) {
        val currentActive = active
        if (currentActive.isEmpty()) return Long.MIN_VALUE
        activeBufferedUs(currentActive.map { queues[it]?.largestQueuedTimestampUs ?: Long.MIN_VALUE })
    }

    private fun seekEngine(positionUs: Long) {
        val start = info.startUs.takeIf { it != AetherEngineNative.NO_TIMESTAMP } ?: 0L
        leg?.connection?.seek(positionUs + start)
    }

    override fun discardBuffer(positionUs: Long, toKeyframe: Boolean) {
        playheadUs = positionUs
        synchronized(writeLock) { queues.values.forEach { it.discardTo(positionUs, toKeyframe, true) } }
    }

    override fun readDiscontinuity() = C.TIME_UNSET

    override fun seekToUs(positionUs: Long): Long {
        playheadUs = positionUs
        synchronized(writeLock) {
            if (!isLive) seekTargetUs = positionUs
            // Within what's buffered: no trip to the network.
            val activeQueues = queues.filterKeys { it in active }.values
            if (activeQueues.isNotEmpty() && activeQueues.all { it.seekTo(positionUs, false) }) return positionUs
            seekGeneration++
            queues.values.forEach { it.reset() }
            declared.clear()
            started.clear()
            ended = false
            seekEngine(positionUs)
        }
        return positionUs
    }

    override fun getAdjustedSeekPositionUs(positionUs: Long, seekParameters: SeekParameters) = positionUs

    override fun getBufferedPositionUs(): Long {
        if (ended && failure == null) return C.TIME_END_OF_SOURCE
        val buffered = bufferedUs()
        return if (buffered == Long.MIN_VALUE) playheadUs else buffered
    }

    override fun getNextLoadPositionUs() = if (ended) C.TIME_END_OF_SOURCE else getBufferedPositionUs()

    override fun continueLoading(loadingInfo: LoadingInfo) = false

    override fun isLoading() = !ended && !released

    override fun reevaluateBuffer(positionUs: Long) = Unit

    fun release() {
        released = true
        reader?.join(1_000)
        leg?.connection?.close()
        leg = null
        failover.release()
        synchronized(writeLock) { queues.values.forEach { it.release() } }
    }

    private inner class EngineStream(val queue: SampleQueue) : SampleStream {
        override fun isReady() = queue.isReady(ended)

        override fun maybeThrowError() {
            failure?.let { throw it }
        }

        override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int) =
            queue.read(formatHolder, buffer, readFlags, ended)

        override fun skipData(positionUs: Long): Int {
            val count = queue.getSkipCount(positionUs, ended)
            queue.skip(count)
            return count
        }
    }

    private companion object {
        const val TAG = "AetherEngine"
        const val TICK_MS = 500L
        const val WARNED_LOG_MS = 2_000L
        /** How long one read waits for a packet: short, so the live watch keeps its rhythm. */
        const val READ_WAIT_MS = 50
    }
}

/**
 * Returns the minimum buffered timestamp across all active tracks, or [Long.MIN_VALUE]
 * if there are no active tracks or any active track has no queued samples yet.
 */
internal fun activeBufferedUs(activeTimestampsUs: Collection<Long>): Long {
    if (activeTimestampsUs.isEmpty()) return Long.MIN_VALUE
    var min = Long.MAX_VALUE
    for (ts in activeTimestampsUs) {
        if (ts == Long.MIN_VALUE) return Long.MIN_VALUE
        if (ts < min) min = ts
    }
    return min
}

/** Maximum distance behind `seekTargetUs` that counts as a normal keyframe-backward landing (µs). */
internal const val SEEK_PREROLL_BACKWARD_SLACK_US = 30_000_000L

/**
 * Drops non-video packets on non-live streams whose end lies before [seekTargetUs],
 * avoiding stuffing pre-target audio into the audio sample queue after a keyframe seek.
 * Guarded by [backwardSlackUs] (30 s, matching Apple `SeekPreroll`) so a mis-landed
 * seek (e.g. a cueless MKV falling back to `t = 0`) does not silently drop minutes of audio.
 */
internal fun shouldDropPreTargetPacket(
    isLive: Boolean,
    isVideo: Boolean,
    placedUs: Long,
    durationUs: Long,
    seekTargetUs: Long,
    backwardSlackUs: Long = SEEK_PREROLL_BACKWARD_SLACK_US,
): Boolean {
    if (isLive || isVideo) return false
    if (placedUs < seekTargetUs - backwardSlackUs) return false
    return placedUs + durationUs.coerceAtLeast(0L) < seekTargetUs
}
