package org.flashdrop.app

/** Pure helpers with no Android dependencies, so they run as plain JVM unit tests. */
object NativeLogic {
    /** Public address of the web app. A link to it (from a QR code or a message) is opened inside this app instead. */
    const val PAGES_HOST = "srivarshan3005-oss.github.io"
    const val APP_PATH = "/FlashDrop/"

    private val BAD_CHARS = Regex("[\\u0000-\\u001f<>:\"|?*]")

    /** A file name that is safe to create in Downloads: no folders, no control or reserved characters, not hidden, bounded. */
    fun safeName(raw: String): String {
        val n = raw.substringAfterLast('/').substringAfterLast('\\').replace(BAD_CHARS, "_").trim().trimStart('.')
        return n.ifEmpty { "FlashDrop-file" }.take(180)
    }

    /**
     * Maps a link to the public web app onto the bundled copy (same path, query and fragment, so pairing links keep
     * working offline). Returns null for any other link: those are never loaded in the app.
     */
    fun mapIncomingLink(scheme: String?, host: String?, encodedPath: String?, encodedQuery: String?, encodedFragment: String?, appOrigin: String): String? {
        if (scheme != "https" || host != PAGES_HOST) return null
        val path = encodedPath ?: return null
        if (!path.startsWith(APP_PATH) || path.contains("..") || path.contains("//") || path.contains('\\')) return null
        val sb = StringBuilder(appOrigin).append(path)
        if (!encodedQuery.isNullOrEmpty()) sb.append('?').append(encodedQuery)
        if (!encodedFragment.isNullOrEmpty()) sb.append('#').append(encodedFragment)
        return sb.toString()
    }

    private val RESERVED = setOf("CON", "PRN", "AUX", "NUL") + (1..9).map { "COM$it" } + (1..9).map { "LPT$it" }

    /** True when [s] is safe as one path segment: no separators, no `..`, no control characters, no reserved device names. */
    fun validSegment(s: String): Boolean {
        if (s.isEmpty() || s.length > 180 || s == "." || s == ".." || s.endsWith('.') || s.endsWith(' ')) return false
        if (s.any { it.isISOControl() || "<>:\"/\\|?*".indexOf(it) >= 0 }) return false
        return s.substringBefore('.').uppercase() !in RESERVED
    }

    fun clampPercent(p: Int): Int = p.coerceIn(0, 100)

    const val MAX_SHARED = 200

    /** Only other apps' content URIs: never file paths, and never this app's own providers. */
    fun isShareable(scheme: String?, authority: String?, ownPackage: String): Boolean {
        if (scheme != "content" || authority.isNullOrEmpty()) return false
        val host = authority.substringAfterLast('@')
        return host != ownPackage && !host.startsWith("$ownPackage.")
    }
}
