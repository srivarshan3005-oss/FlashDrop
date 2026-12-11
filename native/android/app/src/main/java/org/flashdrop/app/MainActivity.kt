package org.flashdrop.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewAssetLoader
import java.io.OutputStream

/**
 * FlashDrop for Android: the existing web app, bundled into the APK and shown in a WebView. All transfer logic stays in
 * the web code (WebRTC, hashing, recovery). This file only adds what a WebView lacks:
 *  - the bundled app served from a fixed https origin (works with no network),
 *  - a file picker, camera permission for QR scanning (only for that origin),
 *  - saving received files to Downloads (WebView cannot save blob: downloads by itself),
 *  - blocking navigation away from the app (external links open in the browser).
 * NOT BUILT OR TESTED: see native/README.md.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var web: WebView
    private var pendingFilePicker: ValueCallback<Array<Uri>>? = null
    private var pendingCameraRequest: PermissionRequest? = null

    private val appOrigin = "https://$HOST"
    private val defaultUrl = "$appOrigin/FlashDrop/index.html"
    private var notificationAsked = false
    private val nativeFs = NativeFs(this) { id, handle, name ->
        runOnUiThread { web.evaluateJavascript("window.__fdFsResolve && window.__fdFsResolve($id,$handle,${org.json.JSONObject.quote(name)})", null) }
    }

    /** A link to the public web app is opened inside the bundled copy; anything else falls back to the start page. */
    private fun urlFor(intent: Intent?): String {
        val u = intent?.data ?: return defaultUrl
        return NativeLogic.mapIncomingLink(u.scheme, u.host, u.encodedPath, u.encodedQuery, u.encodedFragment, appOrigin) ?: defaultUrl
    }

    /** Files shared from another app, handed to the page the next time it asks for files. */
    private var sharedUris: List<Uri> = emptyList()

    /** WebView reads these content URIs as it sends, so nothing is copied or loaded whole here. */
    @Suppress("DEPRECATION")
    private fun takeShare(intent: Intent?) {
        val found: List<Uri> = when (intent?.action) {
            Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
            Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty().filterNotNull()
            else -> return
        }
        val usable = found.take(NativeLogic.MAX_SHARED).filter { uri ->
            NativeLogic.isShareable(uri.scheme, uri.authority, packageName) &&
                try { contentResolver.openInputStream(uri)?.use { true } == true } catch (e: Exception) { false }
        }
        sharedUris = usable
        val skipped = found.size - usable.size
        toast(
            if (usable.isEmpty()) "FlashDrop could not read the shared item."
            else "${usable.size} shared file(s) ready. Open Send and tap to choose files." +
                if (skipped > 0) " $skipped could not be added." else "",
        )
    }

    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        pendingFilePicker?.onReceiveValue(uris.toTypedArray())
        pendingFilePicker = null
    }
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* optional: the service runs either way */ }
    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val req = pendingCameraRequest
        pendingCameraRequest = null
        if (req != null) {
            if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else req.deny()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val loader = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/FlashDrop/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web = WebView(this)
        setContentView(web)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage, OPFS and IndexedDB for settings and recovery
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = true
        }
        WebView.setWebContentsDebuggingEnabled(false)
        web.addJavascriptInterface(DownloadBridge(), "FlashDropNative")

        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "https" && url.host == HOST) return false
                // Anything else (documentation links, etc.) opens in the user's browser, never inside the app.
                if (url.scheme == "https" || url.scheme == "http") startActivity(Intent(Intent.ACTION_VIEW, url))
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                pendingFilePicker?.onReceiveValue(null)
                if (sharedUris.isNotEmpty() && params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    pendingFilePicker = null
                    callback.onReceiveValue(sharedUris.toTypedArray())
                    sharedUris = emptyList()
                    return true
                }
                pendingFilePicker = callback
                pickFiles.launch(arrayOf("*/*"))
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                // Only this app's own origin may ask for the camera (QR scanning), and only the camera.
                val ours = request.origin.toString().trimEnd('/') == appOrigin
                val wantsOnlyCamera = request.resources.all { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }
                if (!ours || !wantsOnlyCamera) { request.deny(); return }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else {
                    pendingCameraRequest?.deny()
                    pendingCameraRequest = request
                    askCamera.launch(Manifest.permission.CAMERA)
                }
            }
        }
        // A received file is offered by the web app as <a download href="blob:...">. WebView cannot save that itself:
        // read the blob in small slices and hand them to DownloadBridge, so a large file is never held in memory whole.
        web.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
            if (url.startsWith("blob:")) {
                val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
                web.evaluateJavascript(saveBlobScript(url, name, mimeType ?: "application/octet-stream"), null)
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else { isEnabled = false; onBackPressedDispatcher.onBackPressed() }
            }
        })

        if (savedInstanceState == null) web.loadUrl(urlFor(intent)) else web.restoreState(savedInstanceState)
        if (savedInstanceState == null) takeShare(intent)
    }

    /** singleTask: a pairing link opened while the app is running arrives here instead of starting a second copy. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        takeShare(intent)
        if (intent.data != null) web.loadUrl(urlFor(intent))
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        TransferService.stop(this)
        nativeFs.closeAll()
        pendingFilePicker?.onReceiveValue(null)
        web.destroy()
        super.onDestroy()
    }

    private fun jsString(s: String) = "'" + s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ").replace("\r", " ") + "'"

    private fun saveBlobScript(blobUrl: String, name: String, mime: String): String = """
        (async () => {
          try {
            const blob = await (await fetch(${jsString(blobUrl)})).blob();
            const id = FlashDropNative.begin(${jsString(name)}, ${jsString(mime)});
            if (!id) return;
            const STEP = 1024 * 1024;
            for (let o = 0; o < blob.size; o += STEP) {
              const buf = new Uint8Array(await blob.slice(o, o + STEP).arrayBuffer());
              let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
              if (!FlashDropNative.write(id, btoa(bin))) { FlashDropNative.abort(id); return; }
            }
            FlashDropNative.end(id);
          } catch (e) { FlashDropNative.fail(String(e)); }
        })();
    """.trimIndent()

    /** Streams one downloaded file into the public Downloads folder through MediaStore (no storage permission needed). */
    private inner class DownloadBridge {
        private var nextId = 1
        private val open = HashMap<Int, Pair<Uri, OutputStream>>()

        private fun safeName(raw: String): String = NativeLogic.safeName(raw)

        @JavascriptInterface
        @Synchronized
        fun begin(name: String, mime: String): Int {
            return try {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safeName(name))
                    put(MediaStore.Downloads.MIME_TYPE, "application/octet-stream") // never let the OS guess an executable type
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/FlashDrop")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return 0
                val out = contentResolver.openOutputStream(uri) ?: return 0
                val id = nextId++
                open[id] = uri to out
                id
            } catch (e: Exception) { toast("Could not save the file: ${e.message}"); 0 }
        }

        @JavascriptInterface
        @Synchronized
        fun write(id: Int, base64: String): Boolean {
            val entry = open[id] ?: return false
            return try { entry.second.write(Base64.decode(base64, Base64.DEFAULT)); true } catch (e: Exception) { toast("Saving failed (storage full?)"); false }
        }

        @JavascriptInterface
        @Synchronized
        fun end(id: Int) {
            val (uri, out) = open.remove(id) ?: return
            try {
                out.close()
                contentResolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                toast("Saved to Downloads/FlashDrop")
            } catch (e: Exception) { toast("Could not finish saving: ${e.message}") }
        }

        @JavascriptInterface
        @Synchronized
        fun abort(id: Int) {
            val (uri, out) = open.remove(id) ?: return
            runCatching { out.close() }
            runCatching { contentResolver.delete(uri, null, null) }
        }

        /**
         * Called by the web app (src/app/native.ts) with only a yes/no flag and a percentage. While a transfer is active the
         * foreground service keeps the process alive in the background; it stops when the transfer ends.
         */
        @JavascriptInterface
        fun setTransferActive(active: Boolean, percent: Int) {
            if (!active) { TransferService.stop(this@MainActivity); return }
            if (Build.VERSION.SDK_INT >= 33 && !notificationAsked &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notificationAsked = true
                runOnUiThread { askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS) }
            }
            TransferService.update(this@MainActivity, NativeLogic.clampPercent(percent))
        }

        // --- native file saving (see src/core/native-fs.ts); handles only, never paths or URIs ---
        @JavascriptInterface fun fsPick(kind: String, suggestedName: String): Int = nativeFs.pick(kind, suggestedName)
        @JavascriptInterface fun fsExists(folder: Int, dirsJson: String, name: String): Boolean = nativeFs.exists(folder, dirsJson, name)
        @JavascriptInterface fun fsOpen(handle: Int, dirsJson: String, name: String): Int = nativeFs.open(handle, dirsJson, name)
        @JavascriptInterface fun fsWrite(writer: Int, base64: String): Boolean = nativeFs.write(writer, base64)
        @JavascriptInterface fun fsClose(writer: Int): String = nativeFs.close(writer)
        @JavascriptInterface fun fsAbort(writer: Int) = nativeFs.abort(writer)

        @JavascriptInterface
        fun fail(message: String) = toast("Could not save the file: ${message.take(120)}")
    }

    private fun toast(text: String) = runOnUiThread { Toast.makeText(this, text, Toast.LENGTH_LONG).show() }

    companion object {
        private const val HOST = "appassets.androidplatform.net"
    }
}
