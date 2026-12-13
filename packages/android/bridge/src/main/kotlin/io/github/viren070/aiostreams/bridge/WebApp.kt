package io.github.viren070.aiostreams.bridge

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import java.io.ByteArrayInputStream

/**
 * The bundled web app, served from the APK's `assets/web` at a secure origin,
 * or a dev server's page in its place.
 */
class WebApp(private val devUrl: String?) {
    val startUrl: String = devUrl ?: "$ORIGIN/index.html"

    val origins: Set<String> = setOfNotNull(ORIGIN, devUrl?.let(::originOf))

    /**
     * `chooseFiles` shows the system's picker for a file input and `openIntent`
     * an `intent:` link, which a WebView can't do on its own. `rendererGone` hears
     * that the page's renderer crashed or was ended, after which `webView` can't
     * be used. `thumbnail` is the JPEG the app serves at a path, called off the
     * main thread. `guide` is a guide the app has read, at `/__epg/<id>`, deleted
     * once served.
     */
    @SuppressLint("SetJavaScriptEnabled")
    fun configure(
        webView: WebView,
        chooseFiles: (multiple: Boolean, picked: ValueCallback<Array<Uri>>) -> Unit,
        openIntent: (link: String) -> Unit,
        rendererGone: (crashed: Boolean) -> Unit,
        thumbnail: (path: String) -> ByteArray?,
        guide: (id: String) -> java.io.File? = { null },
    ) {
        val assets = WebViewAssetLoader.AssetsPathHandler(webView.context)
        val loader = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/") { path -> assets.handle("web/${path.ifEmpty { "index.html" }}") }
            .build()
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // Servers on the local network are often plain http.
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            // A pinch or double tap would otherwise zoom the page.
            setSupportZoom(false)
            // Lets a TV's page lay out wider than the screen's dp and fit it.
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        webView.setBackgroundColor(Color.TRANSPARENT)
        // Kept alive behind other apps, where the page still reports playback.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                picked: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                chooseFiles(params.mode == FileChooserParams.MODE_OPEN_MULTIPLE, picked)
                return true
            }
        }
        webView.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? =
                proxiedImage(request.url)
                    ?: servedGuide(request.url, guide)
                    ?: request.url.path?.let(thumbnail)?.let { WebResourceResponse("image/jpeg", null, ByteArrayInputStream(it)) }
                    ?: loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (originOf(request.url.toString()) in origins) return false
                if (request.url.scheme == "intent") {
                    openIntent(request.url.toString())
                    return true
                }
                try {
                    view.context.startActivity(
                        Intent(Intent.ACTION_VIEW, request.url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    )
                } catch (_: ActivityNotFoundException) {
                }
                return true
            }

            // Unhandled, the WebView ends the whole app with its renderer.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                rendererGone(detail.didCrash())
                return true
            }
        }
    }

    private companion object {
        const val HOST = "appassets.androidplatform.net"
        const val IMAGE_PATH = "/__image"
        const val IMAGE_TIMEOUT_MS = 10_000

        /**
         * An http image, such as an IPTV channel's logo, fetched for the page at
         * `$ORIGIN/__image?u=…`: the secure page can't load it itself, as the
         * WebView upgrades it to https, which few logo hosts serve.
         */
        fun proxiedImage(url: Uri): WebResourceResponse? {
            if (url.host != HOST || url.path != IMAGE_PATH) return null
            val target = url.getQueryParameter("u")
            if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) {
                return WebResourceResponse("text/plain", null, 400, "Bad Request", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            return try {
                val connection = (java.net.URL(target).openConnection() as java.net.HttpURLConnection).apply {
                    connectTimeout = IMAGE_TIMEOUT_MS
                    readTimeout = IMAGE_TIMEOUT_MS
                    instanceFollowRedirects = true
                    setRequestProperty("User-Agent", "Onda")
                }
                val code = connection.responseCode
                val type = connection.contentType?.substringBefore(';')?.trim().orEmpty()
                if (code !in 200..299 || !type.startsWith("image/")) {
                    connection.disconnect()
                    WebResourceResponse("text/plain", null, 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                } else {
                    WebResourceResponse(
                        type, null, 200, "OK",
                        mapOf("Cache-Control" to "max-age=86400", "Access-Control-Allow-Origin" to "*"),
                        connection.inputStream,
                    )
                }
            } catch (_: java.io.IOException) {
                WebResourceResponse("text/plain", null, 502, "Bad Gateway", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
        }
        const val ORIGIN = "https://$HOST"
        const val GUIDE_PATH = "/__epg/"

        fun servedGuide(url: Uri, guide: (id: String) -> java.io.File?): WebResourceResponse? {
            val path = url.path ?: return null
            if (url.host != HOST || !path.startsWith(GUIDE_PATH)) return null
            val file = guide(path.removePrefix(GUIDE_PATH))?.takeIf { it.isFile }
                ?: return WebResourceResponse("text/plain", null, 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            // Read once: the page asks for it the moment it is ready.
            val stream = object : java.io.FileInputStream(file) {
                override fun close() {
                    super.close()
                    file.delete()
                }
            }
            return WebResourceResponse("application/json", "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"), stream)
        }

        fun originOf(url: String): String? {
            val uri = Uri.parse(url)
            val scheme = uri.scheme ?: return null
            val host = uri.host ?: return null
            return if (uri.port == -1) "$scheme://$host" else "$scheme://$host:${uri.port}"
        }
    }
}
