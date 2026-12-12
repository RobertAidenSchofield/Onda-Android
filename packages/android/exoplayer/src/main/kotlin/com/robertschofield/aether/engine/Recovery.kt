package com.robertschofield.aether.engine

/**
 * How many times a stream may reconnect, and how long each attempt waits:
 * 0, 1, 2, 4, 8, 8… seconds, as on Apple TV. The budget refills once the
 * stream has played steadily again, so a channel that drops once an hour
 * never runs out.
 */
class ReconnectBudget(
    private val delaysMs: List<Long>,
    private val overloadedDelaysMs: List<Long> = delaysMs,
) {
    /** Attempts spent since the stream last played steadily. */
    var spent = 0
        private set

    val size: Int get() = delaysMs.size

    val isSpent: Boolean get() = spent >= delaysMs.size

    /** The wait before the next attempt, or null once the budget is spent. */
    fun next(overloaded: Boolean = false): Long? {
        val schedule = if (overloaded) overloadedDelaysMs else delaysMs
        return schedule.getOrNull(spent)?.also { spent += 1 }
    }

    /** The stream played steadily again. */
    fun refill() {
        spent = 0
    }

    companion object {
        private val STEPS_MS = listOf(0L, 1_000L, 2_000L, 4_000L, 8_000L, 8_000L)
        private val OVERLOADED_STEPS_MS = listOf(5_000L, 10_000L, 20_000L, 30_000L, 30_000L, 30_000L)

        fun standard(attempts: Int): ReconnectBudget {
            val count = attempts.coerceAtLeast(0)
            return ReconnectBudget(
                delaysMs = List(count) { STEPS_MS.getOrElse(it) { STEPS_MS.last() } },
                overloadedDelaysMs = List(count) { OVERLOADED_STEPS_MS.getOrElse(it) { OVERLOADED_STEPS_MS.last() } },
            )
        }
    }
}

/** Why a stream couldn't be played, for the screen to put into words. */
enum class FailureKind {
    /** The provider answered with an error (an HTTP 4xx or 5xx). */
    REFUSED,

    /** The server didn't answer. */
    UNREACHABLE,

    /** This device can't decode the stream's format. */
    UNSUPPORTED_FORMAT,

    /** No decoder was free: a box that can't decode another stream at once (Multi-View). */
    DECODER_BUSY,

    /** It played, then stopped, and reconnecting didn't bring it back. */
    STOPPED,
}

/** What a player error leads to: see [decideOnError]. */
sealed interface ErrorAction {
    /** Play it with Media3's own path instead, without spending a reconnect. */
    data object FallBackToMedia3 : ErrorAction

    /** Load it again after [delayMs]. */
    data class Reconnect(val delayMs: Long) : ErrorAction

    /** A live HLS stream fell behind the playlist's window: rejoin at the live edge, no reconnect spent. */
    data object RejoinLiveEdge : ErrorAction

    data class Fail(val kind: FailureKind) : ErrorAction
}

/**
 * The player's answer to an error, the same for full screen and every tile.
 *
 * Through the engine, a stream it couldn't open, never got playing, or whose
 * packets this device's decoders refuse goes to Media3 at once: retrying the
 * engine would only fail the same way until the budget ran out. A live
 * stream the engine had playing has already been reconnected inside the
 * engine (its own budget, splicing each new connection in), so its error is
 * final. A live stream on Media3's path reconnects on [budget].
 */
fun decideOnError(
    errorCode: Int,
    engineCouldNotOpen: Boolean,
    started: Boolean,
    onEngine: Boolean,
    isLive: Boolean,
    budget: ReconnectBudget,
    httpStatusCode: Int? = null,
): ErrorAction {
    if (errorCode == ERROR_BEHIND_LIVE_WINDOW && isLive) return ErrorAction.RejoinLiveEdge
    // HTTP 404: the stream doesn't exist — retrying or switching engines won't bring it back.
    if (httpStatusCode == 404) return ErrorAction.Fail(FailureKind.REFUSED)
    val decoderFault = errorCode in DECODER_ERRORS
    if (onEngine && (engineCouldNotOpen || !started || decoderFault)) return ErrorAction.FallBackToMedia3
    val kind = describe(errorCode)
    if (kind == FailureKind.UNSUPPORTED_FORMAT || kind == FailureKind.DECODER_BUSY) return ErrorAction.Fail(kind)
    val overloaded = httpStatusCode == 429 || (httpStatusCode != null && httpStatusCode in 500..599)
    if (isLive && !onEngine) budget.next(overloaded = overloaded)?.let { return ErrorAction.Reconnect(it) }
    return ErrorAction.Fail(if (started) FailureKind.STOPPED else kind)
}

/** Media3's error codes, grouped the way the screen explains them. */
fun describe(errorCode: Int): FailureKind = when (errorCode) {
    ERROR_BAD_HTTP_STATUS -> FailureKind.REFUSED
    ERROR_CONNECTION_FAILED, ERROR_CONNECTION_TIMEOUT -> FailureKind.UNREACHABLE
    ERROR_DECODER_INIT_FAILED -> FailureKind.DECODER_BUSY
    ERROR_FORMAT_UNSUPPORTED, ERROR_DECODING_FORMAT_UNSUPPORTED, ERROR_DECODING_FORMAT_EXCEEDS_CAPABILITIES -> FailureKind.UNSUPPORTED_FORMAT
    else -> FailureKind.STOPPED
}

// PlaybackException's codes, here so the policy is plain JVM code its tests can run.
internal const val ERROR_BEHIND_LIVE_WINDOW = 1002
internal const val ERROR_CONNECTION_FAILED = 2001
internal const val ERROR_CONNECTION_TIMEOUT = 2002
internal const val ERROR_BAD_HTTP_STATUS = 2004
internal const val ERROR_FORMAT_UNSUPPORTED = 3003
internal const val ERROR_DECODER_INIT_FAILED = 4001
internal const val ERROR_DECODING_FORMAT_EXCEEDS_CAPABILITIES = 4004
internal const val ERROR_DECODING_FORMAT_UNSUPPORTED = 4005

/** Decoding (4xxx) and audio output (5xxx) failures: what a decoder or the audio sink refused. */
internal val DECODER_ERRORS = 4000..5999
