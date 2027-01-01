package dev.fleetfrog.app.library

import android.content.Context
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubProblem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

private val checksum = Regex("[0-9a-f]{64}")

internal fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

internal fun InputStream.copyUpTo(limit: Long, output: OutputStream?): String? {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(1 shl 16)
    var total = 0L
    while (true) {
        val count = read(buffer)
        if (count < 0) break
        total += count
        if (total > limit) return null
        digest.update(buffer, 0, count)
        output?.write(buffer, 0, count)
    }
    return if (total == limit) hex(digest.digest()) else null
}

internal fun matches(place: File, file: LibraryFile) =
    place.isFile && place.length() == file.size && place.inputStream().use { it.copyUpTo(file.size, null) } == file.sha256

class ItemFiles(
    files: List<LibraryFile>,
    private val directory: File,
    private val check: () -> Unit = {},
    private val download: suspend (LibraryFile, File) -> Unit,
) {
    private val listed = files.associateBy { it.path }
    private val ready = ConcurrentHashMap<String, File>()
    private val turns = ConcurrentHashMap<String, Mutex>()

    fun listed(path: String) = listed[path]
    fun opened(path: String) = ready[path]?.takeIf(File::isFile)

    suspend fun open(path: String): File {
        check()
        opened(path)?.let { return it }
        val file = listed[path]?.takeIf { it.available }
        val place = file?.let(::place) ?: throw HubProblem("This file is missing from the Library.")
        return turns.getOrPut(place.path) { Mutex() }.withLock {
            withContext(Dispatchers.IO) {
                if (!matches(place, file)) fetch(file, place)
                place.also { ready[path] = it }
            }
        }
    }

    private suspend fun fetch(file: LibraryFile, place: File) {
        val folder = requireNotNull(place.parentFile)
        if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException()
        val received = File.createTempFile("download", null, directory)
        try {
            download(file, received)
            if (!matches(received, file)) throw HubProblem("The file didn't arrive intact. Try again.")
            if (!received.renameTo(place)) throw IOException()
        } finally {
            received.delete()
        }
    }

    private fun place(file: LibraryFile): File? {
        val sha = file.sha256?.takeIf(checksum::matches) ?: return null
        val name = file.name.takeIf { it !in listOf("", ".", "..") && '\u0000' !in it } ?: return null
        return File(File(directory, sha), name)
    }
}

object LibraryCache {
    private fun root(context: Context) = File(context.cacheDir, "library")

    fun clear(context: Context) { root(context).deleteRecursively() }

    fun shared(context: Context, place: File) =
        place.copyTo(File(File(File(root(context), "shared"), requireNotNull(place.parentFile).name), place.name), overwrite = true)

    fun files(context: Context, hub: Hub, saved: SavedFiles?, item: LibraryItem) =
        ItemFiles(item.files, File(File(root(context), hub.signInKey), item.entry.id)) { file, place ->
            saved?.stored(item.entry.id, file)?.copyTo(place, overwrite = true) ?: hub.download(file, place)
        }
}
