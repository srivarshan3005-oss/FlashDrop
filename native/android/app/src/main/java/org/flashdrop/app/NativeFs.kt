package org.flashdrop.app

import android.net.Uri
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.documentfile.provider.DocumentFile
import org.json.JSONArray
import java.io.OutputStream

/**
 * Android Storage Access Framework side of src/core/native-fs.ts. The web page gets small integer handles for locations the
 * USER picked in the system file UI; it never gets a URI. Data is streamed straight into the picked document, so nothing large
 * is held in memory. Files inside a picked folder are never overwritten.
 * NOT COMPILED OR RUN in the environment that wrote it.
 */
class NativeFs(private val activity: ComponentActivity, private val resolve: (id: Int, handle: Int, name: String) -> Unit) {
    private sealed class Dest {
        class SingleFile(val uri: Uri, val name: String) : Dest()
        class Folder(val doc: DocumentFile) : Dest()
    }
    private class Writer(val out: OutputStream, val doc: DocumentFile?, val uri: Uri)

    private val dests = HashMap<Int, Dest>()
    private val writers = HashMap<Int, Writer>()
    private var next = 1
    private var pendingId = -1

    private val saveLauncher = activity.registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri -> finishPick(uri, folder = false) }
    private val folderLauncher = activity.registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri -> finishPick(uri, folder = true) }

    /** Starts a system picker. Returns a request id (the result arrives through [resolve]) or -1 if one is already open. */
    @Synchronized
    fun pick(kind: String, suggested: String): Int {
        if (pendingId >= 0 || dests.size >= MAX_HANDLES) return -1
        pendingId = next++
        val id = pendingId
        activity.runOnUiThread {
            if (kind == "folder") folderLauncher.launch(null) else saveLauncher.launch(NativeLogic.safeName(suggested))
        }
        return id
    }

    @Synchronized
    private fun finishPick(uri: Uri?, folder: Boolean) {
        val id = pendingId
        pendingId = -1
        if (id < 0) return
        if (uri == null) return resolve(id, -1, "")
        val dest: Dest
        val name: String
        if (folder) {
            val doc = DocumentFile.fromTreeUri(activity, uri) ?: return resolve(id, -1, "")
            dest = Dest.Folder(doc)
            name = doc.name ?: "Folder"
        } else {
            name = DocumentFile.fromSingleUri(activity, uri)?.name ?: "FlashDrop-file"
            dest = Dest.SingleFile(uri, name)
        }
        val handle = next++
        dests[handle] = dest
        resolve(id, handle, name)
    }

    private fun dirs(json: String): List<String>? = try {
        val a = JSONArray(json)
        (0 until a.length()).map { a.getString(it) }.takeIf { it.size <= 32 && it.all(NativeLogic::validSegment) }
    } catch (_: Exception) { null }

    private fun walk(root: DocumentFile, path: List<String>, create: Boolean): DocumentFile? {
        var d = root
        for (seg in path) {
            val child = d.findFile(seg)
            d = when {
                child != null && child.isDirectory -> child
                child != null -> return null
                create -> d.createDirectory(seg) ?: return null
                else -> return null
            }
        }
        return d
    }

    @Synchronized
    fun exists(handle: Int, dirsJson: String, name: String): Boolean {
        val folder = (dests[handle] as? Dest.Folder)?.doc ?: return false
        val path = dirs(dirsJson) ?: return false
        if (!NativeLogic.validSegment(name)) return false
        return walk(folder, path, create = false)?.findFile(name) != null
    }

    /** Returns a writer id, or -1 when the target is invalid, already exists (folders), or cannot be created. */
    @Synchronized
    fun open(handle: Int, dirsJson: String, name: String): Int {
        if (writers.size >= MAX_WRITERS) return -1
        return try {
            val resolver = activity.contentResolver
            val writer = when (val d = dests[handle]) {
                is Dest.SingleFile -> Writer(resolver.openOutputStream(d.uri, "wt") ?: return -1, null, d.uri)
                is Dest.Folder -> {
                    val path = dirs(dirsJson) ?: return -1
                    if (!NativeLogic.validSegment(name)) return -1
                    val parent = walk(d.doc, path, create = true) ?: return -1
                    if (parent.findFile(name) != null) return -1
                    // a real MIME type stops some providers from appending an extension such as ".bin"
                    val ext = name.substringAfterLast('.', "").lowercase()
                    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                    val file = parent.createFile(mime, name) ?: return -1
                    Writer(resolver.openOutputStream(file.uri, "w") ?: return -1, file, file.uri)
                }
                null -> return -1
            }
            val id = next++
            writers[id] = writer
            id
        } catch (_: Exception) { -1 }
    }

    fun write(id: Int, base64: String): Boolean {
        val w = synchronized(this) { writers[id] } ?: return false
        return try { w.out.write(Base64.decode(base64, Base64.NO_WRAP)); true } catch (_: Exception) { false }
    }

    @Synchronized
    fun close(id: Int): String {
        val w = writers.remove(id) ?: return ""
        return try {
            w.out.flush(); w.out.close()
            DocumentFile.fromSingleUri(activity, w.uri)?.name ?: ""
        } catch (_: Exception) { "" }
    }

    @Synchronized
    fun abort(id: Int) {
        val w = writers.remove(id) ?: return
        try { w.out.close() } catch (_: Exception) { /* already closed */ }
        try { (w.doc ?: DocumentFile.fromSingleUri(activity, w.uri))?.delete() } catch (_: Exception) { /* provider refused */ }
    }

    /** Activity is going away: unfinished files are partial, so remove them rather than leave something that looks complete. */
    @Synchronized
    fun closeAll() {
        writers.keys.toList().forEach { abort(it) }
        dests.clear()
    }

    private companion object {
        const val MAX_WRITERS = 16
        const val MAX_HANDLES = 64
    }
}
