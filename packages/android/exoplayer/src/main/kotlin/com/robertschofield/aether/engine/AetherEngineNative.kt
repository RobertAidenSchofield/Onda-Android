package com.robertschofield.aether.engine

import java.nio.ByteBuffer

/**
 * The shared Swift core in libAetherNative (android/native, EngineBridge.swift):
 * the Aether Engine's demuxer and its source monitor. Present in 64-bit builds;
 * [available] says whether this device's library has it.
 *
 * Nothing here blocks on the network except [awaitOpen] and [read], each for
 * at most the timeout given: opening and closing return at once.
 */
object AetherEngineNative {
    /**
     * Whether the library loaded. A library that can't load (a C++ runtime
     * older than the one it was built against, say) leaves the engine off and
     * playback on Media3, instead of failing every load that asks.
     */
    private val loaded: Boolean = runCatching { System.loadLibrary("AetherNative") }
        .onFailure { android.util.Log.w("AetherEngine", "Onda Engine unavailable: ${it.message}") }
        .isSuccess

    /** Starts opening [url]; returns a handle at once. [awaitOpen] says when it has answered. */
    external fun open(url: ByteArray, headersJson: ByteArray, live: Boolean): Long

    /** Waits up to [timeoutMs]: [OPENED], [OPENING] (ask again) or [OPEN_FAILED]. */
    external fun awaitOpen(handle: Long, timeoutMs: Int): Int

    /** JSON: `{durationUs?, startUs, seekable, format, tracks: [...]}` or `{error}`. */
    external fun info(handle: Long): ByteArray

    /** Starts reading these streams (the `stream` numbers [info] lists); later calls add streams. */
    external fun select(handle: Long, streams: IntArray)

    /**
     * The next packet into [buffer] (direct), its timing into [meta]: [stream,
     * ptsUs, dtsUs, keyframe, durationUs]. A byte count, or one of the READ_ values.
     */
    external fun read(handle: Long, buffer: ByteBuffer, meta: LongArray, timeoutMs: Int): Int

    /** Seeks to engine time [timeUs] (the timeline [info]'s startUs belongs to). */
    external fun seek(handle: Long, timeUs: Long)

    /** [out] = [seconds the reader has waited on the network without a byte, bytes delivered]. */
    external fun health(handle: Long, out: DoubleArray)

    /** Stops reading and frees the source, off the caller's thread. */
    external fun close(handle: Long)

    // The shared core's LiveSourceMonitor: source warnings and the live cushion's rate.

    external fun monitorNew(cushion: Boolean): Long

    /** One observation: 0, [MONITOR_SILENT], [MONITOR_SLOW] or [MONITOR_RECOVERED]. */
    external fun monitorObserve(
        monitor: Long,
        now: Double,
        expecting: Boolean,
        ioSilence: Double,
        buffered: Double,
        feedEdge: Double,
        playoutRate: Double,
        segmented: Boolean,
    ): Int

    external fun monitorFactor(monitor: Long, buffered: Double): Float
    external fun monitorReset(monitor: Long)
    external fun monitorRearm(monitor: Long, now: Double)
    external fun monitorFree(monitor: Long)

    const val OPENED = 1
    const val OPENING = 0
    const val OPEN_FAILED = -1

    const val READ_NOTHING_YET = -1
    const val READ_ENDED = -2
    const val READ_FAILED = -3
    const val READ_BUFFER_TOO_SMALL = -4

    /** Bit flags carried in `meta[3]` from `read()`. */
    const val FLAG_KEYFRAME = 1L
    const val FLAG_DISCONTINUITY = 2L

    const val MONITOR_SILENT = 1
    const val MONITOR_SLOW = 2
    const val MONITOR_RECOVERED = 3

    /** FFmpeg's "no timestamp" (AV_NOPTS_VALUE). */
    const val NO_TIMESTAMP = Long.MIN_VALUE

    /** Whether this build of the native library includes the engine (64-bit ones do). */
    val available: Boolean by lazy {
        // A 32-bit library has no engine symbols: the call throws UnsatisfiedLinkError.
        loaded && runCatching { info(0); true }.getOrDefault(false)
    }
}
