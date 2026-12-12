package com.robertschofield.aether.engine

/**
 * Where one connection's packets land on the period's timeline, which Media3
 * sees as one unbroken stream however many connections feed it.
 *
 * The first connection sets the timeline: a file from its start time, a live
 * channel from its first packet. A connection spliced in later (a reconnect,
 * or the standby adopted) carries timestamps of its own, so it is shifted to
 * land right after the last sample already queued. Video must restart on a
 * keyframe — a decoder fed frames that refer to one it never got wedges, and
 * no later keyframe cures it — so a spliced connection's packets are dropped
 * until its first video keyframe, and audio from before that keyframe with
 * them, keeping the two in step.
 */
internal class SpliceGate private constructor(
    private val needsKeyframe: Boolean,
    private var landAtUs: Long,
    private var shiftUs: Long?,
    private var spliced: Boolean,
) {
    /** Whether a packet has been placed yet: until then a spliced connection is still finding its keyframe. */
    val placing: Boolean get() = shiftUs != null

    /**
     * Re-arms the keyframe gate after an internal FFmpeg reconnect or timeline
     * seam on a live connection, dropping broken mid-GOP P/B frames until the
     * next clean video keyframe arrives so budget MediaCodec decoders don't wedge.
     */
    fun resync(landAtUs: Long) {
        if (!needsKeyframe) return
        this.landAtUs = landAtUs
        shiftUs = null
        spliced = true
    }

    /**
     * The period time of a packet at engine time [timeUs], or null to drop it.
     * [isVideo] and [isKeyframe] describe the packet; the gate only waits for
     * a keyframe when the connection carries video ([needsKeyframe]).
     */
    fun place(timeUs: Long, isVideo: Boolean, isKeyframe: Boolean): Long? {
        val shift = shiftUs ?: run {
            if (needsKeyframe && !(isVideo && isKeyframe)) return null
            (landAtUs - timeUs).also { shiftUs = it }
        }
        val placed = timeUs + shift
        // Audio from before the keyframe would land before the splice point.
        if (spliced && placed < landAtUs) return null
        return placed
    }

    companion object {
        /** A file: engine time zero is [startUs]. */
        fun file(startUs: Long) = SpliceGate(needsKeyframe = false, landAtUs = 0, shiftUs = -startUs, spliced = false)

        /**
         * A live channel's first connection: waits for the first video keyframe when
         * the channel carries video so budget hardware decoders never start mid-GOP.
         */
        fun firstLive(hasVideo: Boolean = true) =
            SpliceGate(needsKeyframe = hasVideo, landAtUs = 0, shiftUs = null, spliced = hasVideo)

        /** A connection spliced in: lands at [landAtUs], from a video keyframe when it has video. */
        fun spliced(landAtUs: Long, hasVideo: Boolean) = SpliceGate(hasVideo, landAtUs, shiftUs = null, spliced = true)
    }
}

/** What a track is, for matching one connection's tracks to the next one's. */
internal data class TrackKey(val stream: Int, val isVideo: Boolean, val mimeType: String?, val language: String?)

/**
 * Which of a new connection's streams carries each of the period's tracks:
 * period stream → new connection's stream. The same kind and format, the
 * same language where there is one, else the same position among tracks of
 * that kind; each new track used once. Null when a track has no match: the
 * stream changed shape and has to be loaded afresh.
 */
internal fun matchTracks(period: List<TrackKey>, fresh: List<TrackKey>): Map<Int, Int>? {
    val taken = mutableSetOf<Int>()
    val matched = mutableMapOf<Int, Int>()
    for (track in period) {
        val sameKind = { candidate: TrackKey -> candidate.isVideo == track.isVideo && candidate.mimeType == track.mimeType }
        val ordinal = period.filter { it.isVideo == track.isVideo && it.mimeType == track.mimeType }.indexOf(track)
        val candidates = fresh.filter { sameKind(it) && it.stream !in taken }
        val choice = candidates.firstOrNull { track.language != null && it.language == track.language }
            ?: fresh.filter(sameKind).getOrNull(ordinal)?.takeIf { it.stream !in taken }
            ?: candidates.firstOrNull()
            ?: return null
        taken += choice.stream
        matched[track.stream] = choice.stream
    }
    return matched
}
