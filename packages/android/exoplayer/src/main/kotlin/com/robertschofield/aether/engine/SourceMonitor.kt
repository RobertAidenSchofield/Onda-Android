package com.robertschofield.aether.engine

/**
 * The shared core's source monitor (`LiveSourceMonitor`) for one stream:
 * source warnings from what the engine's reader sees, and the live cushion's
 * rate from what the player holds. Observed on the engine's reader thread,
 * its [factor] read on the main thread; the native side is locked.
 */
class SourceMonitor(cushion: Boolean) : AutoCloseable {
    private val handle = AetherEngineNative.monitorNew(cushion)
    @Volatile private var closed = false

    /** One observation: 0, or one of AetherEngineNative's MONITOR_ verdicts. */
    @Synchronized
    fun observe(
        nowSeconds: Double,
        expectingProgress: Boolean,
        ioSilence: Double,
        bufferedAhead: Double,
        feedEdge: Double,
        playoutRate: Double,
        segmented: Boolean,
    ): Int {
        if (closed) return 0
        return AetherEngineNative.monitorObserve(handle, nowSeconds, expectingProgress, ioSilence, bufferedAhead, feedEdge, playoutRate, segmented)
    }

    /** The cushion's rate factor for [bufferedSeconds] ahead: below 1 to build or rescue, above to catch up, 1 otherwise. */
    fun factor(bufferedSeconds: Double): Float = if (closed) 1f else AetherEngineNative.monitorFactor(handle, bufferedSeconds)

    /** A new connection, a seek or a rebuffer: the cushion builds again and any warning is forgotten. */
    fun reset() {
        if (!closed) AetherEngineNative.monitorReset(handle)
    }

    /** The app or the display was away: the silence it left behind isn't the source's. */
    fun rearm(nowSeconds: Double) {
        if (!closed) AetherEngineNative.monitorRearm(handle, nowSeconds)
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        AetherEngineNative.monitorFree(handle)
    }
}
