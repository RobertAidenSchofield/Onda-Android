package io.github.viren070.aiostreams

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.AdapterView
import android.widget.BaseAdapter
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory

/** A live channel the page hands Multi-View. */
class MultiViewChannel(val name: String, val number: String?, val url: String)

/** What the page asked for, held in the process: a big group is too much for an intent. */
object MultiViewHandoff {
    var channels: List<MultiViewChannel> = emptyList()
    /** Indices into [channels] for the views, in order; -1 for an empty view. */
    var slots: IntArray = IntArray(0)
}

/**
 * Multi-View, as in the Apple app and Onda's own Android TV app: two, three or
 * four live channels at once. Sound follows focus. OK on a channel fills the
 * screen with it and Back returns to the grid; holding OK (or Menu) changes its
 * channel; OK on an empty view picks one. Every view is its own player and its
 * own decoder, so a box that runs out says so on that view alone.
 */
class MultiViewActivity : ComponentActivity() {
    private lateinit var channels: List<MultiViewChannel>
    private val tiles = ArrayList<Tile>()
    private lateinit var grid: Grid
    private lateinit var bar: LinearLayout
    private val layoutButtons = ArrayList<TextView>()
    private var picker: View? = null
    private var expanded: Tile? = null
    private val prefs by lazy { getSharedPreferences("multiview", MODE_PRIVATE) }
    private var count = 4
    private val chromeHandler = Handler(Looper.getMainLooper())
    private val hideChrome = Runnable { showChrome(false) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        channels = MultiViewHandoff.channels
        // A process restored without the page's channels has nothing to show.
        if (channels.isEmpty()) return finish()
        WindowCompat.getInsetsController(window, window.decorView).hide(WindowInsetsCompat.Type.systemBars())
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // A phone shows the grid across, as it does the player.
        if (resources.configuration.smallestScreenWidthDp < 600) {
            requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
        count = prefs.getInt("tiles", 4).coerceIn(2, SLOTS)

        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(16), dp(24), dp(16))
        }
        bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        for (n in 2..SLOTS) {
            val button = pill(getString(R.string.multiview_layout, n)) { setCount(n) }
            layoutButtons += button
            bar.addView(button, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginEnd = dp(8) })
        }
        bar.addView(text(getString(R.string.multiview_hint), 13f, MUTED).apply { setPadding(dp(12), 0, 0, 0) })
        column.addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = dp(12) })

        grid = Grid(this)
        column.addView(grid, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        root.addView(column, MATCH_PARENT, MATCH_PARENT)
        setContentView(root)

        val slots = MultiViewHandoff.slots
        repeat(SLOTS) { index ->
            val tile = Tile(this, index)
            tiles += tile
            grid.addView(tile.view)
            slots.getOrNull(index)?.let(channels::getOrNull)?.let(tile::play)
        }
        setCount(count)
        tiles.first().view.post { tiles.first().view.requestFocus() }
        wake()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    picker != null -> closePicker()
                    expanded != null -> expand(null)
                    else -> finish()
                }
            }
        })
    }

    override fun onStart() {
        super.onStart()
        tiles.forEach { it.resume() }
    }

    override fun onStop() {
        super.onStop()
        chromeHandler.removeCallbacks(hideChrome)
        tiles.forEach { it.pause() }
    }

    override fun onDestroy() {
        super.onDestroy()
        tiles.forEach { it.release() }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) wake()
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) wake()
        // Menu changes the channel of the view with focus, as holding OK does.
        if (event.keyCode == KeyEvent.KEYCODE_MENU && event.action == KeyEvent.ACTION_UP && picker == null) {
            tiles.firstOrNull { it.view.hasFocus() }?.let { openPicker(it); return true }
        }
        return super.dispatchKeyEvent(event)
    }

    /** Shows the bar and the channel labels, and hides them again after a few quiet seconds. */
    private fun wake() {
        showChrome(true)
        chromeHandler.removeCallbacks(hideChrome)
        chromeHandler.postDelayed(hideChrome, CHROME_MS)
    }

    private fun showChrome(shown: Boolean) {
        // The picker, or a layout pill with focus, is in use: the next key starts the wait again.
        if (!shown && (picker != null || bar.hasFocus())) return
        val alpha = if (shown) 1f else 0f
        bar.animate().alpha(alpha).setDuration(FADE_MS).start()
        tiles.forEach { it.chrome(alpha) }
    }

    private fun setCount(n: Int) {
        count = n
        prefs.edit().putInt("tiles", n).apply()
        tiles.forEachIndexed { index, tile ->
            val shown = index < n
            tile.view.visibility = if (shown) View.VISIBLE else View.GONE
            // A view the layout hides lets go of its decoder.
            if (!shown) tile.stop() else tile.resume()
        }
        layoutButtons.forEachIndexed { i, button -> button.isSelected = i + 2 == n }
        if (expanded?.index?.let { it >= n } == true) expand(null)
        grid.requestLayout()
    }

    private fun expand(tile: Tile?) {
        expanded = tile
        bar.visibility = if (tile == null) View.VISIBLE else View.GONE
        tiles.forEachIndexed { index, t ->
            t.view.visibility = when {
                index >= count -> View.GONE
                tile == null || t === tile -> View.VISIBLE
                else -> View.INVISIBLE
            }
        }
        grid.requestLayout()
        (tile ?: tiles.firstOrNull { it.view.hasFocus() })?.view?.requestFocus()
    }

    /** The audible view: the one with focus. */
    private fun heard(tile: Tile) = tiles.forEach { it.audible = it === tile }

    private fun openPicker(tile: Tile) {
        if (picker != null) return
        val root = window.decorView.findViewById<ViewGroup>(android.R.id.content)
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xF212131B.toInt())
            setPadding(dp(32), dp(24), dp(32), dp(24))
            isClickable = true
        }
        panel.addView(text(getString(R.string.multiview_choose), 22f, Color.WHITE).apply { setTypeface(typeface, Typeface.BOLD) })
        val list = ListView(this).apply {
            divider = null
            selector = rounded(ACCENT, dp(10))
            setDrawSelectorOnTop(false)
            itemsCanFocus = false
            adapter = object : BaseAdapter() {
                override fun getCount() = channels.size
                override fun getItem(position: Int) = channels[position]
                override fun getItemId(position: Int) = position.toLong()
                override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                    val row = (convertView as? TextView) ?: text("", 18f, Color.WHITE).apply {
                        setPadding(dp(16), dp(10), dp(16), dp(10))
                    }
                    val channel = channels[position]
                    row.text = listOfNotNull(channel.number, channel.name).joinToString("   ")
                    return row
                }
            }
            onItemClickListener = AdapterView.OnItemClickListener { _, _, position, _ ->
                tile.play(channels[position])
                closePicker()
                tile.view.requestFocus()
            }
        }
        panel.addView(list, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f).apply { topMargin = dp(16) })
        root.addView(panel, FrameLayout.LayoutParams(dp(520), MATCH_PARENT, Gravity.START))
        picker = panel
        val current = tile.channel?.let(channels::indexOf)?.takeIf { it >= 0 } ?: 0
        list.setSelection(current)
        list.post { list.requestFocus(); list.setSelection(current) }
        pickingFor = tile
    }

    private var pickingFor: Tile? = null

    private fun closePicker() {
        val panel = picker ?: return
        (panel.parent as? ViewGroup)?.removeView(panel)
        picker = null
        pickingFor?.view?.requestFocus()
        pickingFor = null
        wake()
    }

    /** The views, as the Apple app lays them out: two side by side, two over one, two by two; each the largest 16:9 that fits. */
    private inner class Grid(context: Context) : ViewGroup(context) {
        private val gap get() = dp(12)

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            val height = MeasureSpec.getSize(heightMeasureSpec)
            setMeasuredDimension(width, height)
            val (w, h) = tileSize(width, height)
            for (i in 0 until childCount) {
                val child = getChildAt(i)
                val full = expanded != null && child === expanded?.view
                child.measure(
                    MeasureSpec.makeMeasureSpec(if (full) width else w, MeasureSpec.EXACTLY),
                    MeasureSpec.makeMeasureSpec(if (full) height else h, MeasureSpec.EXACTLY),
                )
            }
        }

        private fun rows(): List<List<Int>> = when (count) {
            2 -> listOf(listOf(0, 1))
            3 -> listOf(listOf(0, 1), listOf(2))
            else -> listOf(listOf(0, 1), listOf(2, 3))
        }

        private fun tileSize(width: Int, height: Int): Pair<Int, Int> {
            val rows = rows()
            val columns = rows.maxOf { it.size }
            val across = (width - gap * (columns - 1)) / columns
            val down = (height - gap * (rows.size - 1)) / rows.size
            val w = minOf(across, down * 16 / 9)
            return w to w * 9 / 16
        }

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            val width = r - l
            val height = b - t
            expanded?.let {
                it.view.layout(0, 0, width, height)
                return
            }
            val (w, h) = tileSize(width, height)
            val rows = rows()
            val total = rows.size * h + gap * (rows.size - 1)
            var y = (height - total) / 2
            for (row in rows) {
                val rowWidth = row.size * w + gap * (row.size - 1)
                var x = (width - rowWidth) / 2
                for (index in row) {
                    tiles[index].view.layout(x, y, x + w, y + h)
                    x += w + gap
                }
                y += h + gap
            }
        }
    }

    /** One view: its own player, surface and label. */
    private inner class Tile(context: Context, val index: Int) {
        var channel: MultiViewChannel? = null
            private set
        private var player: ExoPlayer? = null
        private var retries = 0
        private val handler = Handler(Looper.getMainLooper())
        // Shown only while a channel plays: a surface punches through to black, hiding the empty view's card.
        private val surface = SurfaceView(context).apply { visibility = View.GONE }
        private val label = text("", 14f, Color.WHITE).apply {
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(10), dp(4), dp(10), dp(4))
        }
        private val status = text(getString(R.string.multiview_add), 18f, MUTED).apply { gravity = Gravity.CENTER }
        private val spinner = ProgressBar(context).apply { visibility = View.GONE }
        private val ring = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setStroke(dp(3), Color.TRANSPARENT)
        }

        @SuppressLint("ClickableViewAccessibility")
        val view: FrameLayout = FrameLayout(context).apply {
            isFocusable = true
            isClickable = true
            isLongClickable = true
            background = rounded(0xFF1C1D27.toInt(), dp(12))
            clipToOutline = true
            foreground = ring
            addView(surface, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            addView(status, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT).apply { setMargins(dp(16), 0, dp(16), 0) })
            addView(spinner, FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER))
            addView(label, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply {
                setMargins(dp(10), 0, 0, dp(10))
            })
            label.visibility = View.GONE
            setOnFocusChangeListener { _, focused ->
                ring.setStroke(dp(3), if (focused) ACCENT else Color.TRANSPARENT)
                if (focused) heard(this@Tile)
            }
            setOnClickListener {
                when {
                    channel == null -> openPicker(this@Tile)
                    // A tap gives no focus: on a quiet view it picks the one heard first.
                    !isInTouchMode || hasFocus() || expanded != null -> expand(if (expanded === this@Tile) null else this@Tile)
                    else -> requestFocus()
                }
            }
            setOnLongClickListener { openPicker(this@Tile); true }
        }

        var audible = false
            set(value) {
                field = value
                player?.volume = if (value) 1f else 0f
                label.background = rounded(if (value) ACCENT else 0xB307080C.toInt(), dp(6))
                label.setTextColor(if (value) Color.BLACK else Color.WHITE)
            }

        init {
            audible = false
        }

        fun chrome(alpha: Float) {
            label.animate().alpha(alpha).setDuration(FADE_MS).start()
        }

        fun play(next: MultiViewChannel) {
            channel = next
            retries = 0
            label.text = listOfNotNull(next.number, next.name).joinToString("  ")
            label.visibility = View.VISIBLE
            start()
        }

        private fun start() {
            val channel = channel ?: return
            if (view.visibility == View.GONE) return
            handler.removeCallbacksAndMessages(null)
            release()
            status.visibility = View.GONE
            spinner.visibility = View.VISIBLE
            surface.visibility = View.VISIBLE
            val http = DefaultHttpDataSource.Factory()
                .setUserAgent("Onda/1.0 (Android)")
                .setAllowCrossProtocolRedirects(true)
            val player = ExoPlayer.Builder(this@MultiViewActivity)
                .setRenderersFactory(DefaultRenderersFactory(this@MultiViewActivity).setEnableDecoderFallback(true))
                .setMediaSourceFactory(DefaultMediaSourceFactory(http))
                .build()
            this.player = player
            player.setVideoSurfaceView(surface)
            player.volume = if (audible) 1f else 0f
            player.addListener(object : Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    spinner.visibility = if (state == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
                    if (state == Player.STATE_READY) retries = 0
                    // A live stream that ends has dropped: join it again.
                    if (state == Player.STATE_ENDED) retry()
                }

                override fun onPlayerError(error: PlaybackException) {
                    spinner.visibility = View.GONE
                    val decoder = error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ||
                        error.errorCode == PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED
                    if (decoder) {
                        // Another try won't find a decoder the box hasn't got.
                        fail(getString(R.string.multiview_no_decoder))
                    } else {
                        retry()
                    }
                }
            })
            val item = MediaItem.Builder().setUri(channel.url).apply {
                if (channel.url.substringBefore('?').endsWith(".m3u8", ignoreCase = true)) setMimeType(MimeTypes.APPLICATION_M3U8)
            }.build()
            player.setMediaItem(item)
            player.prepare()
            player.playWhenReady = true
        }

        private fun retry() {
            if (retries >= MAX_RETRIES) return fail(getString(R.string.multiview_failed))
            retries++
            spinner.visibility = View.VISIBLE
            handler.postDelayed({ start() }, RETRY_MS * retries)
        }

        private fun fail(message: String) {
            release()
            surface.visibility = View.GONE
            spinner.visibility = View.GONE
            status.text = message
            status.visibility = View.VISIBLE
        }

        fun resume() {
            if (channel != null && player == null && view.visibility != View.GONE) start()
        }

        fun pause() {
            handler.removeCallbacksAndMessages(null)
            release()
        }

        fun stop() = pause()

        fun release() {
            player?.let {
                it.clearVideoSurfaceView(surface)
                it.release()
            }
            player = null
        }
    }

    private fun pill(label: String, onClick: () -> Unit) = text(label, 14f, Color.WHITE).apply {
        isFocusable = true
        isClickable = true
        setPadding(dp(16), dp(6), dp(16), dp(6))
        val idle = rounded(0x24FFFFFF, dp(16))
        val chosen = rounded(Color.WHITE, dp(16))
        fun paint() {
            val on = isSelected || hasFocus()
            background = if (on) chosen else idle
            setTextColor(if (on) Color.BLACK else Color.WHITE)
        }
        setOnFocusChangeListener { _, _ -> paint() }
        setOnClickListener { onClick(); paint() }
        viewTreeObserver.addOnGlobalLayoutListener { paint() }
    }

    private fun text(value: String, size: Float, color: Int) = TextView(this).apply {
        text = value
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        setTextColor(color)
        maxLines = 2
    }

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radius.toFloat()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val SLOTS = 4
        private const val MAX_RETRIES = 4
        private const val RETRY_MS = 2_000L
        private const val CHROME_MS = 4_000L
        private const val FADE_MS = 250L
        private val ACCENT = 0xFF9F92FF.toInt()
        private const val MUTED = 0xFF9A9CAE.toInt()

        fun start(context: Context) {
            context.startActivity(Intent(context, MultiViewActivity::class.java))
        }
    }
}
