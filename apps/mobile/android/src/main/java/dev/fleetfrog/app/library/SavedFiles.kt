package dev.fleetfrog.app.library

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.Duration
import java.time.Instant
import java.util.UUID

private const val manifest = "item.json"
private const val iconPrefix = "icon-"
private const val spareSpace = 1_000_000L
internal const val lockedMessage = "Saved files are locked. Sign in again to open them."
private const val noSpace = "There isn't enough space on this device."
private val warningPeriod = Duration.ofDays(7)
private val checkEvery = Duration.ofMinutes(15)

private fun named(text: String) = hex(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))

private fun replace(place: File, write: (File) -> Unit) {
    val folder = requireNotNull(place.parentFile)
    if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException()
    val written = File.createTempFile("write", null, folder)
    try {
        write(written)
        if (!written.renameTo(place)) throw IOException()
    } finally {
        written.delete()
    }
}

private data class SavedSignIn(val key: String, val account: String, val expires: Instant) {
    constructor(json: JSONObject) : this(json.getString("key"), json.getString("account"), Instant.parse(json.getString("expires")))

    fun json() = JSONObject().put("key", key).put("account", account).put("expires", expires.toString())
}

val LocalSavedFiles = staticCompositionLocalOf<SavedFiles?> { null }

class SavedFiles(
    private val home: File,
    private val signInKey: String,
    private val scope: CoroutineScope,
    private val now: () -> Instant = Instant::now,
    private val details: suspend (String) -> LibraryItem,
    private val picture: suspend (String) -> ByteArray,
    private val download: suspend (LibraryFile, File) -> Unit,
) {
    private val signInPlace = File(home, "sign-in.json")
    private val jobs = mutableStateMapOf<String, Job>()
    @Volatile private var closed = false
    private var held by mutableStateOf(false)
    private var checked: Instant? = null
    private var checking = false
    private var edits = 0
    private var leaving by mutableStateOf<Map<String, Boolean>>(emptyMap())
    private var unavailable by mutableStateOf<Set<String>>(emptySet())
    private var signIn by mutableStateOf<SavedSignIn?>(null)
    val problems = mutableStateMapOf<String, String>()
    var copies by mutableStateOf<Map<String, LibraryItem>>(emptyMap())
        private set

    val known get() = signIn != null
    val open get() = signIn?.let { it.expires > now() } ?: false
    val locked get() = held && !open
    val endsSoon get() = signIn?.expires?.takeIf { open && copies.isNotEmpty() && it < now() + warningPeriod }

    fun belongsTo(hub: Hub) = !closed && signInKey == hub.signInKey
    fun has(id: String) = open && id in copies
    fun saving(id: String) = id in jobs
    val listed get() = copies.values.filter { it.entry.id !in leaving && it.entry.id !in unavailable }

    fun hold(id: String, holdsItems: Boolean) { leaving = leaving + (id to holdsItems) }
    fun release(id: String) { leaving = leaving - id }
    fun trashed(id: String) {
        unavailable = unavailable + id
        release(id)
    }

    fun files(id: String): Pair<LibraryItem, ItemFiles>? {
        val item = copies[id]?.takeIf { open } ?: return null
        return directory(id)?.let { item to ItemFiles(item.files, it, { if (!open) throw HubProblem(lockedMessage) }, download) }
    }

    fun iconPlace(entry: LibraryEntry): File? = entry.iconUrl?.takeIf { has(entry.id) }?.let { address ->
        directory(entry.id)?.let { File(it, iconPrefix + named(address)) }
    }

    suspend fun load() = withContext(Dispatchers.IO) {
        signIn = readSignIn()?.takeIf { it.key == signInKey }
        if (signIn != null) readCopies()
        else held = home.walk().maxDepth(3).any { it.name == manifest }
    }

    suspend fun confirm(account: String, expires: Instant) = withContext(Dispatchers.IO) {
        if (closed) return@withContext
        val folder = named(account)
        home.listFiles().orEmpty().filter { it.isDirectory && it.name != folder }.forEach(File::deleteRecursively)
        keep(SavedSignIn(signInKey, account, expires))
        readCopies()
    }

    fun stored(id: String, file: LibraryFile): File? {
        val kept = copies[id]?.takeIf { open }?.files?.firstOrNull { it.sha256 == file.sha256 } ?: return null
        return directory(id)?.let { File(File(it, requireNotNull(kept.sha256)), kept.name) }?.takeIf { matches(it, file) }
    }

    @Synchronized fun renewed(expires: Instant) {
        val saved = signIn?.takeIf { !closed } ?: return
        if (Duration.between(saved.expires, expires).abs() > Duration.ofMinutes(1)) keep(saved.copy(expires = expires))
    }

    @Synchronized fun lock() {
        held = held || copies.isNotEmpty()
        signIn = null
        copies = emptyMap()
        if (!closed) signInPlace.delete()
        jobs.values.toList().forEach { it.cancel() }
    }

    suspend fun clear() {
        if (closed) return
        close()
        withContext(Dispatchers.IO) {
            lock()
            home.deleteRecursively()
        }
        held = false
        problems.clear()
    }

    suspend fun close() {
        closed = true
        jobs.values.toList().forEach { it.cancelAndJoin() }
    }

    suspend fun updateAll(early: Boolean = false) {
        if (closed || checking || !open || copies.isEmpty()) return
        if (!early && checked?.let { now() < it + checkEvery } == true) return
        checking = true
        try {
            val edited = edits
            for (id in copies.keys.toList()) if (id !in leaving && !check(id)) return
            if (edited == edits && leaving.isEmpty()) checked = now()
        } finally {
            checking = false
        }
    }

    suspend fun edited(id: String, holdsItems: Boolean) {
        edits++
        checked = null
        if (closed || !open) return
        if (holdsItems) updateAll(early = true) else if (id in copies) check(id)
    }

    private suspend fun check(id: String): Boolean {
        try {
            update(details(id), quiet = true)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val refused = error as? HubProblem
            if (refused?.expired == true || (error is IOException && refused == null)) return false
            if (refused?.itemUnavailable == true) gone(id)
        }
        return true
    }

    suspend fun update(latest: LibraryItem, quiet: Boolean = false): Pair<LibraryItem, ItemFiles>? {
        val id = latest.entry.id
        unavailable = unavailable - id
        val kept = copies[id]?.takeIf { open } ?: return null
        val merged = latest.keepingFiles(kept)
        val lacksIcon = iconPlace(merged.entry)?.let { withContext(Dispatchers.IO) { !it.isFile } } == true
        val started = if (lacksIcon || kept.source.toString() != merged.source.toString()) save(merged, null, quiet) else null
        try {
            jobs[id]?.join()
        } catch (cancelled: CancellationException) {
            if (quiet) started?.cancel()
            throw cancelled
        }
        return files(id)
    }

    fun save(item: LibraryItem, opened: ItemFiles?, quiet: Boolean = false): Job? {
        val id = item.entry.id
        if (closed || !open || id in jobs) return null
        val folder = directory(id) ?: return null
        problems.remove(id)
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val filesSaved = copies[id]?.source?.toString() == item.source.toString()
                withContext(Dispatchers.IO) {
                    if (!filesSaved) collect(item, opened, folder)
                    item.entry.iconUrl?.let { keepIcon(it, folder) }
                }
                if (!filesSaved) withContext(NonCancellable) {
                    withContext(Dispatchers.IO) { replace(File(folder, manifest)) { it.writeText(item.source.toString()) } }
                    publish(item, folder)
                    withContext(Dispatchers.IO) { keepOnlyFilesOf(item, folder) }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                val full = error is IOException && error !is HubProblem && !hasRoom(item, folder)
                if (!quiet) problems[id] = if (full) noSpace else failure(error)
            } finally {
                jobs.remove(id)
            }
        }
        jobs[id] = job
        job.start()
        return job
    }

    suspend fun gone(id: String) {
        when {
            id in leaving -> Unit
            true in leaving.values -> unavailable = unavailable + id
            else -> remove(id)
        }
    }

    suspend fun remove(id: String) {
        if (closed) return
        jobs[id]?.cancelAndJoin()
        problems.remove(id)
        val folder = directory(id) ?: return
        copies = copies - id
        unavailable = unavailable - id
        held = copies.isNotEmpty()
        withContext(Dispatchers.IO) { folder.deleteRecursively() }
    }

    @Synchronized private fun publish(item: LibraryItem, folder: File) {
        if (closed || directory(item.entry.id) != folder) return
        copies = copies + (item.entry.id to item)
        held = true
    }

    private fun hasRoom(item: LibraryItem, folder: File) = folder.usableSpace - spareSpace >= item.files
        .filter { it.available && !File(File(folder, requireNotNull(it.sha256)), it.name).isFile }.sumOf { it.size }

    private suspend fun collect(item: LibraryItem, opened: ItemFiles?, folder: File) {
        val files = item.files.filter { it.available }
        val emptied = item.entry.folder != null && item.version != null && item.files.isEmpty()
        if (files.isEmpty() && !emptied) throw HubProblem("This file is missing from the Library.")
        if (!folder.isDirectory) folder.mkdirs()
        if (!folder.isDirectory || !hasRoom(item, folder)) throw HubProblem(noSpace)
        val kept = ItemFiles(item.files, folder) { file, place ->
            (opened?.opened(file.path) ?: stored(item.entry.id, file))?.copyTo(place, overwrite = true) ?: download(file, place)
        }
        files.forEach { kept.open(it.path) }
    }

    private suspend fun keepIcon(address: String, folder: File) {
        val place = File(folder, iconPrefix + named(address))
        if (place.isFile) return
        try {
            val bytes = picture(address)
            replace(place) { it.writeBytes(bytes) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
        }
    }

    private fun keepOnlyFilesOf(item: LibraryItem, folder: File) {
        val icon = item.entry.iconUrl?.let { iconPrefix + named(it) }
        val names = item.files.filter { it.available }.groupBy({ it.sha256 }, { it.name })
        for (place in folder.listFiles().orEmpty().filter { it.name != manifest && it.name != icon }) {
            val kept = names[place.name]
            if (kept == null) place.deleteRecursively()
            else place.listFiles().orEmpty().filter { it.name !in kept }.forEach(File::delete)
        }
    }

    private fun directory(id: String) = signIn?.let { File(File(home, named(it.account)), UUID.fromString(id).toString()) }

    private fun readSignIn() = runCatching { SavedSignIn(JSONObject(signInPlace.readText())) }.getOrNull()

    @Synchronized private fun keep(saved: SavedSignIn) {
        if (closed) return
        signIn = saved
        runCatching { replace(signInPlace) { it.writeText(saved.json().toString()) } }
    }

    private fun readCopies() {
        val account = signIn?.account ?: return
        val folders = File(home, named(account)).listFiles().orEmpty()
        folders.filter { !File(it, manifest).isFile }.forEach(File::deleteRecursively)
        copies = folders.mapNotNull { folder ->
            runCatching { LibraryItem(JSONObject(File(folder, manifest).readText())) }.getOrNull()?.takeIf { it.entry.id == folder.name }
                ?.also { keepOnlyFilesOf(it, folder) }
        }.associateBy { it.entry.id }
        held = copies.isNotEmpty()
    }

    companion object {
        fun home(root: File, origin: String) = File(root, named(origin))

        fun keepOnly(root: File, origins: List<String>) {
            val known = origins.mapTo(HashSet(), ::named)
            root.listFiles().orEmpty().filter { it.name !in known }.forEach(File::deleteRecursively)
        }
    }
}
