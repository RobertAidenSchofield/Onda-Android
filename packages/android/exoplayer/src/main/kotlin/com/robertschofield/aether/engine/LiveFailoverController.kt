package com.robertschofield.aether.engine

/** Non-blocking open state of a [ConnectionHandle]. */
internal enum class OpenStatus {
    OPENING,
    OPENED,
    FAILED,
}

/** Diagnostic details when a connection fails to open or stops reading. */
internal data class ConnectionFailure(
    val message: String? = null,
    /** Typed HTTP failure class from the native engine (`"notFound"`, `"tooManyRequests"`, `"serverError"`, …). */
    val httpFailure: String? = null,
)

/**
 * Narrow handle to one engine connection, decoupled from JNI and Media3 so
 * [LiveFailoverController] runs and tests on plain JVM.
 */
internal interface ConnectionHandle {
    fun pollOpen(): OpenStatus
    fun failure(): ConnectionFailure
    fun close()
}

/** Outcome of handing an opened [ConnectionHandle] to the period for track matching and splicing. */
internal sealed interface AdoptResult {
    /** Matched tracks and spliced onto the period timeline. */
    data object Adopted : AdoptResult

    /** The connection reported an error before it could be adopted; retry on the budget unless 404. */
    data class TransientFailure(val failure: ConnectionFailure) : AdoptResult

    /** Tracks did not match the period's active tracks; the stream changed shape. */
    data object FormatChanged : AdoptResult
}

/** Classification of a live drop, matching Apple `StreamRecovery.Drop`. */
internal enum class LiveDropKind {
    /** Transient network/EOF drop: normal fast backoff (0, 1, 2, 4, 8, 8 s). */
    INTERRUPTED,

    /** HTTP 429 or 5xx: overloaded server/panel, slower backoff (5, 10, 20, 30, 30, 30 s). */
    OVERLOADED,

    /** HTTP 404: stream does not exist, stop immediately without reconnecting. */
    NOT_FOUND,
}

/**
 * Classifies a [ConnectionFailure] into a [LiveDropKind], preferring the typed
 * `httpFailure` from `EngineError.HTTPFailure` and falling back to HTTP status
 * codes in the error message.
 */
internal fun classifyLiveDrop(failure: ConnectionFailure): LiveDropKind {
    when (failure.httpFailure) {
        "notFound" -> return LiveDropKind.NOT_FOUND
        "tooManyRequests", "serverError" -> return LiveDropKind.OVERLOADED
    }
    val msg = failure.message ?: return LiveDropKind.INTERRUPTED
    if (HTTP_404_REGEX.containsMatchIn(msg)) return LiveDropKind.NOT_FOUND
    if (HTTP_OVERLOADED_REGEX.containsMatchIn(msg)) return LiveDropKind.OVERLOADED
    return LiveDropKind.INTERRUPTED
}

private val HTTP_404_REGEX = Regex("""\b404\b""")
private val HTTP_OVERLOADED_REGEX = Regex("""\b(?:429|5\d\d|5XX)\b""", RegexOption.IGNORE_CASE)

/**
 * Pure-JVM state machine for live stream failover inside [EnginePeriod]:
 * standby opening and switching, starvation detection, bounded reconnect
 * backoff (with HTTP 404 immediate stop and HTTP 429/5xx overloaded backoff
 * matching Apple `StreamRecovery`), and steady-playback budget refill.
 */
internal class LiveFailoverController(
    reconnectAttempts: Int,
    private val openTimeoutMs: Long = 20_000L,
    private val standbyReconnect: Boolean = true,
    private val clock: () -> Long,
    private val openConnection: () -> ConnectionHandle,
    private val onRetireCurrent: () -> Unit,
    private val onAdopt: (handle: ConnectionHandle, viaStandby: Boolean) -> AdoptResult,
    private val onResetMonitor: () -> Unit = {},
    private val onWarning: (silent: Boolean, bufferedSeconds: Double) -> Unit = { _, _ -> },
    private val onRecovered: () -> Unit = {},
    private val onStandbyOpened: () -> Unit = {},
    private val onReconnecting: (attempt: Int, of: Int) -> Unit = { _, _ -> },
    private val onReconnected: (viaStandby: Boolean) -> Unit = {},
    private val onFatalFailure: (reason: String) -> Unit = {},
    private val log: (String) -> Unit = {},
) {
    private val budget = ReconnectBudget.standard(reconnectAttempts)
    private var refilled = true
    var warning: Boolean = false
        private set

    private var standby: ConnectionHandle? = null
    private var standbyReady = false

    private var reconnecting = false
    private var pendingAt = 0L
    private var pending: ConnectionHandle? = null
    private var pendingOpenedAt = 0L

    private var adoptedAt: Long = clock()
    @Volatile private var lastDeliveredAt: Long = adoptedAt
    @Volatile private var lastVideoDeliveredAt: Long = adoptedAt

    /** Records that a sample was queued on the current connection. */
    fun onSampleDelivered(isVideo: Boolean) {
        val now = clock()
        lastDeliveredAt = now
        if (isVideo) lastVideoDeliveredAt = now
    }

    /** Acts on a verdict from `SourceMonitor.observe` (`MONITOR_SILENT`, `MONITOR_SLOW`, `MONITOR_RECOVERED`). */
    fun onMonitorVerdict(verdict: Int, bufferedSeconds: Double) {
        when (verdict) {
            MONITOR_SILENT, MONITOR_SLOW -> {
                warning = true
                val silent = verdict == MONITOR_SILENT
                onWarning(silent, bufferedSeconds)
                // Only for a silent connection: many accounts allow one connection
                // at a time, and a second beside one that still delivers could cost
                // the viewer the stream that works. A silent one is already lost,
                // and FFmpeg is reconnecting it meanwhile; whichever answers first plays on.
                if (silent && standbyReconnect && standby == null) {
                    log("Opening a standby connection")
                    standby = openConnection()
                    onStandbyOpened()
                }
            }
            MONITOR_RECOVERED -> {
                warning = false
                log("Source recovered")
                discardStandby()
                onRecovered()
            }
        }
    }

    /**
     * Periodic tick (500 ms in [EnginePeriod]): switches to a ready standby when
     * buffer runs low under a warning, detects starvation, refills the reconnect
     * budget after steady playback, and advances standby / reconnect opens.
     */
    fun tick(
        hasCurrentLeg: Boolean,
        hasDeliveredAny: Boolean,
        hasActiveVideo: Boolean,
        aheadUs: Long,
        silenceSeconds: Double = 0.0,
    ) {
        val now = clock()
        if (hasCurrentLeg) {
            val ready = standby?.takeIf { standbyReady }
            if (ready != null && warning && aheadUs < STANDBY_SWITCH_AHEAD_US) {
                standby = null
                standbyReady = false
                log("Switching to the standby connection with ${aheadUs / 1000} ms left")
                onRetireCurrent()
                adopt(ready, viaStandby = true)
                return
            }
            // Starved: nothing new to play for a while and next to nothing left.
            // Only once it has played: a first connection that never delivers is
            // the session's start-up watchdog's to judge (it falls back to Media3).
            val starvedMs = now - if (hasActiveVideo) minOf(lastDeliveredAt, lastVideoDeliveredAt) else lastDeliveredAt
            if (hasDeliveredAny && starvedMs >= STARVED_MS && aheadUs < LOST_AHEAD_US) {
                onConnectionLost("nothing to play for ${starvedMs / 1000} s (silent %.1f s)".format(silenceSeconds))
                return
            }
            // Playing steadily again: the next drop gets the whole budget.
            if (!refilled && !warning && now - adoptedAt >= STEADY_MS) {
                budget.refill()
                refilled = true
            }
        }
        pollStandby(hasCurrentLeg)
        pollReconnect(now)
    }

    /**
     * Current connection ended, failed, or starved: retires it, adopts a ready
     * standby if available, or schedules a reconnect (stopping immediately on HTTP 404).
     */
    fun onConnectionLost(reason: String, failure: ConnectionFailure = ConnectionFailure()) {
        log("Connection lost: $reason")
        onRetireCurrent()
        warning = false
        onResetMonitor()
        val dropKind = classifyLiveDrop(failure)
        if (dropKind == LiveDropKind.NOT_FOUND) {
            failNotFound()
            return
        }
        val ready = standby?.takeIf { standbyReady }
        if (ready != null) {
            standby = null
            standbyReady = false
            adopt(ready, viaStandby = true)
        } else {
            scheduleReconnect(clock(), dropKind)
        }
    }

    /** Releases any in-flight standby or reconnect connection. */
    fun release() {
        discardStandby()
        pending?.close()
        pending = null
        reconnecting = false
    }

    private fun pollStandby(hasCurrentLeg: Boolean) {
        val opening = standby ?: return
        if (standbyReady) return
        when (opening.pollOpen()) {
            OpenStatus.OPENED -> {
                standbyReady = true
                log("Standby connection ready")
                // The first connection is already gone: no reason to wait.
                if (!hasCurrentLeg) {
                    standby = null
                    standbyReady = false
                    adopt(opening, viaStandby = true)
                }
            }
            OpenStatus.FAILED -> {
                // A connection-capped account refuses the second connection; the
                // first one's reconnect is then the only way back.
                log("Standby connection refused: ${opening.failure().message}")
                opening.close()
                standby = null
            }
            OpenStatus.OPENING -> Unit
        }
    }

    private fun pollReconnect(now: Long) {
        if (!reconnecting) return
        val opening = pending
        if (opening == null) {
            if (now < pendingAt) return
            pending = openConnection()
            pendingOpenedAt = now
            return
        }
        when (opening.pollOpen()) {
            OpenStatus.OPENED -> {
                pending = null
                adopt(opening, viaStandby = false)
            }
            OpenStatus.FAILED -> {
                val err = opening.failure()
                log("Reconnect ${budget.spent} failed: ${err.message}")
                opening.close()
                pending = null
                val dropKind = classifyLiveDrop(err)
                if (dropKind == LiveDropKind.NOT_FOUND) {
                    failNotFound()
                } else {
                    scheduleReconnect(now, dropKind)
                }
            }
            OpenStatus.OPENING -> if (now - pendingOpenedAt > openTimeoutMs) {
                log("Reconnect ${budget.spent} didn't answer in ${openTimeoutMs / 1000} s")
                opening.close()
                pending = null
                scheduleReconnect(now, LiveDropKind.INTERRUPTED)
            }
        }
    }

    private fun scheduleReconnect(now: Long, dropKind: LiveDropKind) {
        if (dropKind == LiveDropKind.NOT_FOUND) {
            failNotFound()
            return
        }
        val delay = budget.next(overloaded = dropKind == LiveDropKind.OVERLOADED)
        if (delay == null) {
            reconnecting = false
            discardStandby()
            onFatalFailure("Onda Engine reconnected ${budget.size} times without getting the stream back")
            return
        }
        reconnecting = true
        refilled = false
        pendingAt = now + delay
        val attempt = budget.spent
        log("Reconnecting ($attempt of ${budget.size}) in ${delay / 1000} s")
        onReconnecting(attempt, budget.size)
    }

    private fun failNotFound() {
        reconnecting = false
        pending?.close()
        pending = null
        discardStandby()
        onFatalFailure("Onda Engine couldn't find the stream (HTTP 404)")
    }

    private fun adopt(connection: ConnectionHandle, viaStandby: Boolean) {
        when (val result = onAdopt(connection, viaStandby)) {
            AdoptResult.Adopted -> {
                // Whatever else was in flight is no longer needed: this connection plays now.
                pending?.close()
                pending = null
                reconnecting = false
                discardStandby()
                warning = false
                onResetMonitor()
                val now = clock()
                adoptedAt = now
                lastDeliveredAt = now
                lastVideoDeliveredAt = now
                onReconnected(viaStandby)
            }
            is AdoptResult.TransientFailure -> {
                connection.close()
                val dropKind = classifyLiveDrop(result.failure)
                if (dropKind == LiveDropKind.NOT_FOUND) {
                    failNotFound()
                } else {
                    scheduleReconnect(clock(), dropKind)
                }
            }
            AdoptResult.FormatChanged -> {
                connection.close()
                reconnecting = false
                discardStandby()
                onFatalFailure("Onda Engine reconnected, but the stream came back in another format")
            }
        }
    }

    private fun discardStandby() {
        standby?.close()
        standby = null
        standbyReady = false
    }

    companion object {
        /** Mirrors `AetherEngineNative.MONITOR_*` without loading native JNI on plain JVM. */
        const val MONITOR_SILENT = 1
        const val MONITOR_SLOW = 2
        const val MONITOR_RECOVERED = 3

        /** With a warning raised and a standby ready, switch while this much is left to play. */
        const val STANDBY_SWITCH_AHEAD_US = 1_500_000L

        /** A connection that has queued nothing for this long, with this little left to play, is lost. */
        const val STARVED_MS = 8_000L
        const val LOST_AHEAD_US = 500_000L

        /** Playing this long without a warning refills the reconnect budget. */
        const val STEADY_MS = 30_000L
    }
}
