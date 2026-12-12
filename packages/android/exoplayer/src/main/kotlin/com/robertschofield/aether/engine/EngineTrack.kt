package com.robertschofield.aether.engine

import android.util.Base64
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.container.OpusUtil
import androidx.media3.extractor.AacUtil
import androidx.media3.extractor.AvcConfig
import androidx.media3.extractor.HevcConfig
import org.json.JSONObject
import java.io.IOException

/** The engine couldn't open the source, or found nothing Android plays: the cue to fall back to Media3. */
class EngineOpenException(reason: String) : IOException("Onda Engine couldn't open the stream: $reason")

/** What a connection opened: timing, and the tracks Media3 can play. */
@OptIn(UnstableApi::class)
internal class EngineInfo(
    val error: String?,
    val durationUs: Long?,
    val startUs: Long,
    val seekable: Boolean,
    /** FFmpeg's container name: "mpegts", "hls", "matroska,webm"… */
    val format: String,
    val playable: List<EngineTrack>,
    /** Typed HTTP failure class from the native engine (`"notFound"`, `"tooManyRequests"`, `"serverError"`, …). */
    val httpFailure: String? = null,
) {
    /** HLS or DASH: read in segments, so silence between them is normal. */
    val isSegmented: Boolean get() = "hls" in format || "dash" in format

    companion object {
        fun parse(json: String): EngineInfo {
            val root = JSONObject(json)
            if (root.has("error")) {
                return EngineInfo(
                    error = root.getString("error"),
                    durationUs = null,
                    startUs = 0,
                    seekable = false,
                    format = "",
                    playable = emptyList(),
                    httpFailure = root.optString("httpFailure").ifEmpty { null },
                )
            }
            val tracks = root.optJSONArray("tracks")
            val playable = (0 until (tracks?.length() ?: 0)).mapNotNull { EngineTrack.from(tracks!!.getJSONObject(it)) }
            return EngineInfo(
                error = null,
                durationUs = root.optLong("durationUs", -1).takeIf { root.has("durationUs") && it > 0 },
                startUs = root.optLong("startUs", AetherEngineNative.NO_TIMESTAMP),
                seekable = root.optBoolean("seekable"),
                format = root.optString("format"),
                playable = playable,
            )
        }
    }
}

/**
 * One track and how its packets become Media3 samples. H.264/HEVC from MP4
 * or Matroska arrive length-prefixed (avcC/hvcC) and are rewritten to start
 * codes; AAC from MPEG-TS arrives ADTS-framed and loses its headers, its
 * config built from the first one. Each connection has its own: a reconnect
 * may come back with a different config.
 */
@OptIn(UnstableApi::class)
internal class EngineTrack(
    val stream: Int,
    val isVideo: Boolean,
    /** What the container says; [format] completes it where a packet must. */
    val baseFormat: Format,
    private val nalLengthSize: Int,
    private val adts: Boolean,
) {
    /** The format to declare, once known (ADTS AAC needs its first packet). */
    var format: Format? = if (adts) null else baseFormat
        private set

    val key: TrackKey get() = TrackKey(stream, isVideo, baseFormat.sampleMimeType, baseFormat.language)

    /** Rewrites [data] (length [size]) in place or into a new array; returns the sample. */
    fun sample(data: ByteArray, size: Int): Pair<ByteArray, Int> = when {
        nalLengthSize > 0 -> annexB(data, size)
        adts -> stripAdts(data, size)
        else -> data to size
    }

    private fun annexB(data: ByteArray, size: Int): Pair<ByteArray, Int> {
        // Some muxers write start codes despite an avcC/hvcC header: already what Media3 wants.
        if (startsWithStartCode(data, size)) return data to size
        if (nalLengthSize == 4) {
            // Same width as a start code: rewrite in place. A length that runs past
            // the packet means it wasn't length-prefixed after all; stop there.
            var offset = 0
            while (offset + 4 <= size) {
                val length = ((data[offset].toInt() and 0xFF) shl 24) or ((data[offset + 1].toInt() and 0xFF) shl 16) or
                    ((data[offset + 2].toInt() and 0xFF) shl 8) or (data[offset + 3].toInt() and 0xFF)
                if (length < 0 || length > size - offset - 4) break
                data[offset] = 0; data[offset + 1] = 0; data[offset + 2] = 0; data[offset + 3] = 1
                offset += 4 + length
            }
            return data to size
        }
        val out = java.io.ByteArrayOutputStream(size + 64)
        var offset = 0
        while (offset + nalLengthSize <= size) {
            var length = 0
            repeat(nalLengthSize) { length = (length shl 8) or (data[offset + it].toInt() and 0xFF) }
            offset += nalLengthSize
            if (length <= 0 || offset + length > size) break
            out.write(START_CODE)
            out.write(data, offset, length)
            offset += length
        }
        val bytes = out.toByteArray()
        return bytes to bytes.size
    }

    private fun stripAdts(data: ByteArray, size: Int): Pair<ByteArray, Int> {
        if (size < 7 || (data[0].toInt() and 0xFF) != 0xFF || (data[1].toInt() and 0xF0) != 0xF0) {
            // Not framed after all: declare what the container said rather than
            // waiting for a header that never comes, which would hold the
            // player in buffering for good.
            if (format == null) format = baseFormat
            return data to size
        }
        if (format == null) {
            val objectType = ((data[2].toInt() and 0xC0) shr 6) + 1
            val rateIndex = (data[2].toInt() and 0x3C) shr 2
            val channelConfig = ((data[2].toInt() and 0x01) shl 2) or ((data[3].toInt() and 0xC0) shr 6)
            val config = AacUtil.buildAudioSpecificConfig(objectType, rateIndex, channelConfig)
            val parsed = AacUtil.parseAudioSpecificConfig(config)
            format = baseFormat.buildUpon()
                .setInitializationData(listOf(config))
                .setSampleRate(parsed.sampleRateHz)
                .setChannelCount(parsed.channelCount)
                .setCodecs(parsed.codecs)
                .build()
        }
        val header = if ((data[1].toInt() and 0x01) == 0) 9 else 7 // CRC present when protection_absent is 0
        return data.copyOfRange(header, size) to size - header
    }

    companion object {
        private val START_CODE = byteArrayOf(0, 0, 0, 1)

        /** Only the four-byte form: `00 00 01 xx` is also a length prefix of 256–511. */
        private fun startsWithStartCode(data: ByteArray, size: Int) =
            size >= 4 && data[0].toInt() == 0 && data[1].toInt() == 0 && data[2].toInt() == 0 && data[3].toInt() == 1

        fun from(track: JSONObject): EngineTrack? {
            val stream = track.getInt("stream")
            val kind = track.getString("kind")
            val codec = track.getString("codec")
            val extradata = Base64.decode(track.optString("extradata"), Base64.DEFAULT)
            val builder = Format.Builder()
                .setId(stream.toString())
                .setLanguage(track.optString("language").ifEmpty { null })
                .setLabel(track.optString("title").ifEmpty { null })
                .setSelectionFlags(if (track.optBoolean("default")) C.SELECTION_FLAG_DEFAULT else 0)
                .setAverageBitrate(track.optInt("bitrate", Format.NO_VALUE).takeIf { it > 0 } ?: Format.NO_VALUE)
            return when (kind) {
                "video" -> video(stream, codec, extradata, track, builder)
                "audio" -> audio(stream, codec, extradata, track, builder)
                else -> null // subtitles: not yet
            }
        }

        private fun video(stream: Int, codec: String, extradata: ByteArray, track: JSONObject, builder: Format.Builder): EngineTrack? {
            builder.setWidth(track.optInt("width", Format.NO_VALUE))
                .setHeight(track.optInt("height", Format.NO_VALUE))
                .setFrameRate(track.optDouble("fps", Format.NO_VALUE.toDouble()).toFloat())
                .setRotationDegrees(track.optInt("rotation", 0))
            val lengthPrefixed = extradata.isNotEmpty() && extradata[0].toInt() == 1
            return when (codec) {
                "h264" -> {
                    var nal = 0
                    if (lengthPrefixed) {
                        val config = AvcConfig.parse(ParsableByteArray(extradata))
                        builder.setInitializationData(config.initializationData).setCodecs(config.codecs)
                        nal = config.nalUnitLengthFieldLength
                    }
                    EngineTrack(stream, true, builder.setSampleMimeType(MimeTypes.VIDEO_H264).build(), nal, false)
                }
                "hevc" -> {
                    var nal = 0
                    if (lengthPrefixed) {
                        val config = HevcConfig.parse(ParsableByteArray(extradata))
                        builder.setInitializationData(config.initializationData).setCodecs(config.codecs)
                        nal = config.nalUnitLengthFieldLength
                    }
                    EngineTrack(stream, true, builder.setSampleMimeType(MimeTypes.VIDEO_H265).build(), nal, false)
                }
                "mpeg2video" -> EngineTrack(stream, true, builder.setSampleMimeType(MimeTypes.VIDEO_MPEG2)
                    .setInitializationData(listOfNotNull(extradata.takeIf { it.isNotEmpty() })).build(), 0, false)
                "mpeg4" -> EngineTrack(stream, true, builder.setSampleMimeType(MimeTypes.VIDEO_MP4V)
                    .setInitializationData(listOfNotNull(extradata.takeIf { it.isNotEmpty() })).build(), 0, false)
                "av1" -> EngineTrack(stream, true, builder.setSampleMimeType(MimeTypes.VIDEO_AV1).build(), 0, false)
                "vp9" -> EngineTrack(stream, true, builder.setSampleMimeType(MimeTypes.VIDEO_VP9).build(), 0, false)
                else -> null
            }
        }

        private fun audio(stream: Int, codec: String, extradata: ByteArray, track: JSONObject, builder: Format.Builder): EngineTrack? {
            builder.setChannelCount(track.optInt("channels", Format.NO_VALUE))
                .setSampleRate(track.optInt("sampleRate", Format.NO_VALUE))
            val mime = when (codec) {
                "aac" -> MimeTypes.AUDIO_AAC
                "ac3" -> MimeTypes.AUDIO_AC3
                "eac3" -> MimeTypes.AUDIO_E_AC3
                "mp2" -> MimeTypes.AUDIO_MPEG_L2
                "mp3" -> MimeTypes.AUDIO_MPEG
                "dts" -> MimeTypes.AUDIO_DTS
                "opus" -> MimeTypes.AUDIO_OPUS
                "flac" -> MimeTypes.AUDIO_FLAC
                "vorbis" -> MimeTypes.AUDIO_VORBIS
                in PCM_ENCODINGS -> MimeTypes.AUDIO_RAW
                else -> return null
            }
            builder.setSampleMimeType(mime)
            when (codec) {
                "aac" -> if (extradata.isNotEmpty()) {
                    builder.setInitializationData(listOf(extradata))
                    runCatching { AacUtil.parseAudioSpecificConfig(extradata) }.getOrNull()?.let {
                        builder.setSampleRate(it.sampleRateHz).setChannelCount(it.channelCount).setCodecs(it.codecs)
                    }
                }
                // Android's Opus decoder wants the OpusHead, its pre-skip and seek pre-roll.
                "opus" -> builder.setInitializationData(opusHeader(extradata) ?: return null)
                "flac" -> builder.setInitializationData(listOf(flacHeader(extradata) ?: return null))
                "vorbis" -> builder.setInitializationData(vorbisHeaders(extradata) ?: return null)
                in PCM_ENCODINGS -> builder.setPcmEncoding(PCM_ENCODINGS.getValue(codec))
            }
            // AAC from MPEG-TS is ADTS-framed, whether or not probing also found
            // a config: the headers come off either way (stripAdts checks each packet).
            return EngineTrack(stream, false, builder.build(), 0, adts = codec == "aac")
        }

        private val PCM_ENCODINGS = mapOf(
            "pcm_s16le" to C.ENCODING_PCM_16BIT,
            "pcm_s24le" to C.ENCODING_PCM_24BIT,
            "pcm_s32le" to C.ENCODING_PCM_32BIT,
            "pcm_f32le" to C.ENCODING_PCM_FLOAT,
        )

        /** FFmpeg's Opus extradata is the OpusHead; MPEG-TS gets one synthesised by FFmpeg. */
        private fun opusHeader(extradata: ByteArray): List<ByteArray>? =
            extradata.takeIf { it.size >= 19 && String(it, 0, 8, Charsets.US_ASCII) == "OpusHead" }
                ?.let(OpusUtil::buildInitializationData)

        /** "fLaC" and the STREAMINFO block, as Android's FLAC decoder wants it; FFmpeg keeps the bare 34-byte block. */
        internal fun flacHeader(extradata: ByteArray): ByteArray? = when {
            extradata.size >= 4 && String(extradata, 0, 4, Charsets.US_ASCII) == "fLaC" -> extradata
            extradata.size == 34 -> byteArrayOf(0x66, 0x4C, 0x61, 0x43, 0x80.toByte(), 0x00, 0x00, 0x22) + extradata
            else -> null
        }

        /**
         * The identification and setup headers out of FFmpeg's Xiph-laced
         * three (identification, comment, setup), the two Android needs.
         */
        internal fun vorbisHeaders(extradata: ByteArray): List<ByteArray>? {
            if (extradata.isEmpty() || extradata[0].toInt() != 2) return null
            var offset = 1
            val sizes = IntArray(2)
            for (index in 0..1) {
                var size = 0
                while (offset < extradata.size) {
                    val byte = extradata[offset++].toInt() and 0xFF
                    size += byte
                    if (byte != 0xFF) break
                }
                sizes[index] = size
            }
            val identification = offset
            val setup = identification + sizes[0] + sizes[1]
            if (setup >= extradata.size) return null
            return listOf(extradata.copyOfRange(identification, identification + sizes[0]), extradata.copyOfRange(setup, extradata.size))
        }
    }
}
