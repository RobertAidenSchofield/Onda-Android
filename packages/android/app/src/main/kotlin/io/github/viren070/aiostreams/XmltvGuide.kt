package io.github.viren070.aiostreams

import android.util.JsonWriter
import android.util.Xml
import org.xmlpull.v1.XmlPullParser
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPInputStream

/**
 * An IPTV guide read here rather than in the page: a provider's XMLTV runs to
 * hundreds of megabytes, which the page can't hold as one string, let alone
 * parse. It is read as it downloads, keeping only the playlist's channels
 * within the page's few days, and the page gets them as a file of rows:
 * `[key, start, end, title, sub, desc]`.
 *
 * A channel is found by the guide's id or, for a playlist that names none, by
 * one of the guide's display names. Past [cap] programmes, the ones nearest now
 * are kept: what airs from a little before now onwards, then what aired before.
 */
object XmltvGuide {
    class Result(val file: File, val programmes: Int, val channels: Int)

    /** The most programmes the page is handed, which it holds as objects. */
    private const val CAP = 150_000
    private const val HOUR = 3_600_000L
    /** Programmes that ended this long before now are the first to go when there are too many. */
    private const val RECENT = 3 * HOUR

    /** HTML's entities that guides use, which XML doesn't define. */
    private val HTML_ENTITIES = mapOf(
        "nbsp" to " ", "ndash" to "–", "mdash" to "—", "hellip" to "…", "lsquo" to "‘", "rsquo" to "’",
        "ldquo" to "“", "rdquo" to "”", "laquo" to "«", "raquo" to "»", "bull" to "•", "middot" to "·",
        "copy" to "©", "reg" to "®", "trade" to "™", "deg" to "°", "eacute" to "é", "egrave" to "è",
        "ecirc" to "ê", "agrave" to "à", "aacute" to "á", "acirc" to "â", "ccedil" to "ç", "ouml" to "ö",
        "uuml" to "ü", "auml" to "ä", "Ouml" to "Ö", "Uuml" to "Ü", "Auml" to "Ä", "szlig" to "ß",
        "ntilde" to "ñ", "oacute" to "ó", "iacute" to "í", "uacute" to "ú", "Eacute" to "É",
    )

    fun read(
        url: String,
        wanted: Set<String>,
        from: Long,
        to: Long,
        descMax: Int,
        out: File,
        now: Long = System.currentTimeMillis(),
    ): Result {
        val rows = File(out.parentFile, out.name + ".rows")
        val counts = Counts(from, to)
        var written = 0
        val keys = HashSet<String>()
        try {
            DataOutputStream(rows.outputStream().buffered(1 shl 16)).use { sink ->
                open(url).use { input ->
                    parse(input, wanted, from, to, descMax) { key, start, end, title, sub, desc ->
                        sink.writeUTF(key)
                        sink.writeLong(start)
                        sink.writeLong(end)
                        sink.writeUTF(title)
                        sink.writeUTF(sub)
                        sink.writeUTF(desc)
                        counts.add(start, end, now)
                        keys += key
                        written++
                    }
                }
            }
            val (low, high) = counts.keep(now)
            var kept = 0
            JsonWriter(out.bufferedWriter()).use { json ->
                json.beginArray()
                DataInputStream(rows.inputStream().buffered(1 shl 16)).use { source ->
                    repeat(written) {
                        val key = source.readUTF()
                        val start = source.readLong()
                        val end = source.readLong()
                        val title = source.readUTF()
                        val sub = source.readUTF()
                        val desc = source.readUTF()
                        if (end <= low || start >= high) return@repeat
                        json.beginArray()
                        json.value(key).value(start).value(end).value(title)
                        if (sub.isEmpty()) json.nullValue() else json.value(sub)
                        if (desc.isEmpty()) json.nullValue() else json.value(desc)
                        json.endArray()
                        kept++
                    }
                }
                json.endArray()
            }
            return Result(out, kept, keys.size)
        } finally {
            rows.delete()
        }
    }

    /** Follows redirects across http and https, which `HttpURLConnection` won't, and undoes gzip however it's served. */
    private fun open(url: String): InputStream {
        var current = url
        repeat(6) {
            val c = (URL(current).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20_000
                readTimeout = 60_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "Onda/1.0 (Android)")
                setRequestProperty("Accept-Encoding", "gzip")
            }
            val code = c.responseCode
            if (code in 301..308) {
                val location = c.getHeaderField("Location")
                c.disconnect()
                if (location.isNullOrBlank()) throw java.io.IOException("HTTP $code")
                current = URL(URL(current), location).toString()
                return@repeat
            }
            if (code !in 200..299) {
                c.disconnect()
                throw java.io.IOException("HTTP $code")
            }
            // A `.gz` feed is often served as plain bytes with no encoding header: its magic number says.
            val buffered = BufferedInputStream(c.inputStream, 1 shl 16)
            buffered.mark(2)
            val gzip = buffered.read() == 0x1f && buffered.read() == 0x8b
            buffered.reset()
            return if (gzip) BufferedInputStream(GZIPInputStream(buffered, 1 shl 16), 1 shl 16) else buffered
        }
        throw java.io.IOException("Too many redirects")
    }

    private fun parse(
        input: InputStream,
        wanted: Set<String>,
        from: Long,
        to: Long,
        descMax: Int,
        emit: (key: String, start: Long, end: Long, title: String, sub: String, desc: String) -> Unit,
    ) {
        val parser = Xml.newPullParser()
        // Guides use HTML's entities (&nbsp;), which strict XML refuses.
        runCatching { parser.setFeature("http://xmlpull.org/v1/doc/features.html#relaxed", true) }
        // The parser drops an entity it doesn't know ("Friends&nbsp;Live" would read
        // "FriendsLive") and won't be taught any, so HTML's are rewritten on the way in.
        parser.setInput(HtmlEntities(java.io.InputStreamReader(input, charsetOf(input))))
        // The guide's channel id → the key the page knows it by, from its display names.
        val keyOf = HashMap<String, String?>()
        var channelId: String? = null
        var names = ArrayList<String>()
        var programme: Programme? = null
        var field: String? = null
        val text = StringBuilder()
        var emitted = 0

        fun keyFor(id: String): String? = keyOf.getOrPut(id) {
            id.trim().lowercase().takeIf { it in wanted || wanted.isEmpty() }
        }

        try {
            var event = parser.eventType
            while (event != XmlPullParser.END_DOCUMENT) {
                when (event) {
                    XmlPullParser.START_TAG -> when (parser.name) {
                        "channel" -> {
                            channelId = parser.getAttributeValue(null, "id")
                            names = ArrayList()
                        }
                        "display-name" -> if (channelId != null) { field = "name"; text.setLength(0) }
                        "programme" -> {
                            val key = parser.getAttributeValue(null, "channel")?.let(::keyFor)
                            val start = time(parser.getAttributeValue(null, "start"))
                            val end = time(parser.getAttributeValue(null, "stop"))
                            programme = if (key != null && start > 0 && end > start && end >= from && start <= to) {
                                Programme(key, start, end)
                            } else {
                                null
                            }
                        }
                        "title", "sub-title", "desc" -> if (programme != null) {
                            field = parser.name
                            text.setLength(0)
                        }
                    }
                    XmlPullParser.TEXT -> if (field != null) text.append(parser.text)
                    XmlPullParser.END_TAG -> when (parser.name) {
                        "display-name" -> if (field == "name") {
                            names += text.toString().trim().lowercase()
                            field = null
                        }
                        "channel" -> {
                            channelId?.let { id ->
                                val own = id.trim().lowercase()
                                keyOf[id] = when {
                                    wanted.isEmpty() || own in wanted -> own
                                    else -> names.firstOrNull { it in wanted }
                                }
                            }
                            channelId = null
                        }
                        "title", "sub-title", "desc" -> programme?.let { p ->
                            if (field == parser.name) {
                                val value = text.toString().trim()
                                // A guide in several languages lists the first first.
                                when (field) {
                                    "title" -> if (p.title.isEmpty()) p.title = value
                                    "sub-title" -> if (p.sub.isEmpty()) p.sub = value
                                    "desc" -> if (p.desc.isEmpty()) p.desc = value.take(descMax)
                                }
                            }
                            field = null
                        }
                        "programme" -> {
                            programme?.takeIf { it.title.isNotEmpty() }?.let {
                                emit(it.key, it.start, it.end, it.title.take(200), it.sub.take(200), it.desc)
                                emitted++
                            }
                            programme = null
                        }
                    }
                }
                event = parser.next()
            }
        } catch (e: Exception) {
            // A feed cut short or broken near its end still gives what came before.
            if (emitted == 0) throw e
        }
    }

    /** The encoding the XML declaration names, UTF-8 when it names none. */
    private fun charsetOf(input: InputStream): java.nio.charset.Charset {
        input.mark(256)
        val head = ByteArray(256)
        val read = input.read(head).coerceAtLeast(0)
        input.reset()
        val name = Regex("encoding=[\"']([A-Za-z0-9._-]+)").find(String(head, 0, read, Charsets.ISO_8859_1))?.groupValues?.get(1)
        return name?.let { runCatching { java.nio.charset.Charset.forName(it) }.getOrNull() } ?: Charsets.UTF_8
    }

    /**
     * HTML's named entities written as the characters they stand for (each one
     * character); XML's own, and the rest, pass as they are. Works a block at a
     * time: a guide is a few hundred million characters.
     */
    private class HtmlEntities(private val source: java.io.Reader) : java.io.Reader() {
        private val buf = CharArray(1 shl 16)
        private var start = 0
        private var end = 0
        private var eof = false

        private fun fill() {
            if (start > 0) {
                System.arraycopy(buf, start, buf, 0, end - start)
                end -= start
                start = 0
            }
            val read = source.read(buf, end, buf.size - end)
            if (read == -1) eof = true else end += read
        }

        override fun read(out: CharArray, offset: Int, length: Int): Int {
            if (start == end) {
                if (eof) return -1
                fill()
                if (start == end) return if (eof) -1 else 0
            }
            var n = 0
            while (n < length && start < end) {
                val c = buf[start]
                if (c != '&') {
                    out[offset + n++] = c
                    start++
                    continue
                }
                val limit = minOf(end, start + LONGEST_NAME + 2)
                var semi = -1
                for (i in start + 1 until limit) {
                    val x = buf[i]
                    if (x == ';') { semi = i; break }
                    if (!x.isLetterOrDigit() && x != '#') break
                }
                // The name may run past what's read: read on before deciding.
                if (semi == -1 && limit == end && !eof && end - start <= LONGEST_NAME + 1) {
                    if (n > 0) break
                    fill()
                    continue
                }
                val value = if (semi > 0) HTML_ENTITIES[String(buf, start + 1, semi - start - 1)] else null
                if (value != null) {
                    out[offset + n++] = value[0]
                    start = semi + 1
                } else {
                    out[offset + n++] = '&'
                    start++
                }
            }
            return n
        }

        override fun close() = source.close()

        private companion object {
            const val LONGEST_NAME = 8
        }
    }

    private class Programme(val key: String, val start: Long, val end: Long) {
        var title = ""
        var sub = ""
        var desc = ""
    }

    /** Programmes by the hour they start, apart from those over well before now. */
    private class Counts(private val from: Long, to: Long) {
        private val hours = ((to - from) / HOUR + 1).toInt().coerceAtLeast(1)
        private val current = IntArray(hours)
        private val past = IntArray(hours)
        private var total = 0

        fun add(start: Long, end: Long, now: Long) {
            val hour = ((start - from) / HOUR).toInt().coerceIn(0, hours - 1)
            if (end <= now - RECENT) past[hour]++ else current[hour]++
            total++
        }

        /** The stretch kept, as (ends after, starts before). */
        fun keep(now: Long): Pair<Long, Long> {
            if (total <= CAP) return Long.MIN_VALUE to Long.MAX_VALUE
            var kept = 0
            var high = Long.MAX_VALUE
            for (hour in 0 until hours) {
                if (kept + current[hour] > CAP) {
                    high = from + hour * HOUR
                    break
                }
                kept += current[hour]
            }
            if (high != Long.MAX_VALUE) return now - RECENT to high
            // Room left over goes to what aired most recently.
            var low = now - RECENT
            for (hour in hours - 1 downTo 0) {
                if (past[hour] == 0) continue
                if (kept + past[hour] > CAP) break
                kept += past[hour]
                low = from + hour * HOUR
            }
            return low to high
        }
    }

    /** `YYYYMMDDHHMMSS ±HHMM`, or without the offset as UTC. A guide has a million of them, so no `Calendar`. */
    fun time(raw: String?): Long {
        val s = raw?.trim() ?: return 0
        if (s.length < 14) return 0
        fun digits(from: Int, count: Int): Int {
            var value = 0
            for (i in from until from + count) {
                val d = s[i] - '0'
                if (d !in 0..9) return -1
                value = value * 10 + d
            }
            return value
        }
        val year = digits(0, 4)
        val month = digits(4, 2)
        val day = digits(6, 2)
        val hour = digits(8, 2)
        val minute = digits(10, 2)
        val second = digits(12, 2)
        if (year < 0 || month !in 1..12 || day !in 1..31 || hour < 0 || minute < 0 || second < 0) return 0
        val utc = (daysFromCivil(year, month, day) * 86_400L + hour * 3_600L + minute * 60L + second) * 1000L
        var i = 14
        while (i < s.length && s[i] == ' ') i++
        if (i + 5 > s.length || (s[i] != '+' && s[i] != '-')) return utc
        val offsetHours = digits(i + 1, 2)
        val offsetMinutes = digits(i + 3, 2)
        if (offsetHours < 0 || offsetMinutes < 0) return utc
        val offset = (offsetHours * 60L + offsetMinutes) * 60_000L
        return if (s[i] == '-') utc + offset else utc - offset
    }

    /** Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's algorithm). */
    private fun daysFromCivil(year: Int, month: Int, day: Int): Long {
        val y = if (month <= 2) year - 1 else year
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val doy = (153 * (if (month > 2) month - 3 else month + 9) + 2) / 5 + day - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097L + doe - 719_468L
    }
}
