package dev.fleetfrog.app.library

import dev.fleetfrog.app.Dashboard
import dev.fleetfrog.app.instant
import dev.fleetfrog.app.items
import dev.fleetfrog.app.number
import dev.fleetfrog.app.text
import dev.fleetfrog.app.urlEncoded
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

class LibraryFolder(json: JSONObject) {
    val keepTogether = json.getBoolean("keepTogether")
    val files = json.getInt("files")
}

class LibraryLead(json: JSONObject) {
    val path = json.getString("path")
    val size = json.getLong("size")
    val mediaType = json.getString("mediaType")
}

class LibraryContents(json: JSONObject) {
    val version = json.getInt("version")
    val kind = json.getString("kind")
    val missing = json.getBoolean("missing")
    val lead = json.optJSONObject("lead")?.let(::LibraryLead)
}

private val photoTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

class LibraryEntry(private val json: JSONObject) {
    val id = UUID.fromString(json.getString("id")).toString()
    val name = json.getString("name")
    val description = json.text("description")
    val parent = json.text("parent")
    val archived = !json.isNull("archived")
    val project = json.text("project")
    val path = json.getJSONArray("path").let { names -> List(names.length()) { names.getString(it) } }
    val pinned = json.getBoolean("pinned")
    val changed = instant(json.text("changedAt"))
    val folder = json.optJSONObject("folder")?.let(::LibraryFolder)
    val contents = json.optJSONObject("contents")?.let(::LibraryContents)
    private val preview = json.text("previewUrl")
    val opensAsFolder = folder != null && !folder.keepTogether
    val isProjectFolder = folder != null && parent == null && project != null

    fun with(change: JSONObject.() -> Unit) = LibraryEntry(JSONObject(json.toString()).apply(change))

    val kindName = if (folder != null && opensAsFolder) {
        if (folder.files == 1) "1 file" else "${folder.files} files"
    } else when (contents?.kind) {
        "document" -> "Document"
        "tasks" -> "Task list"
        "image" -> "Image"
        "gallery" -> "Gallery"
        "video" -> "Video"
        "model" -> "3D model"
        "website" -> "Website"
        else -> "File"
    }

    val iconUrl = json.text("iconUrl")
    private val icon = json.text("icon")

    private val kindSymbol = if (opensAsFolder) "folder" else when (contents?.kind) {
        "document" -> "file-text"
        "tasks" -> "list-checks"
        "image" -> "image"
        "gallery" -> "images"
        "video" -> "film"
        "model" -> "box"
        "website" -> "app-window"
        else -> "file"
    }

    val symbol by lazy { icon?.takeIf(Dashboard.icons::has) ?: kindSymbol }

    val picture by lazy {
        val lead = contents?.lead
        preview ?: lead?.takeIf { !contents.missing && it.size <= 2_000_000 && it.mediaType in photoTypes }?.let {
            "/mobile/v1/library/items/$id/${contents.version}/contents/" + it.path.split("/").joinToString("/", transform = ::urlEncoded)
        }
    }
}

enum class Viewer { Markdown, Text, Image, Drawing, Pdf, Website, Video, Unknown, Unsupported }

private const val largestText = 2_000_000
private const val largestImage = 50_000_000
private val textTypes = setOf("application/json", "application/toml", "application/xml", "application/yaml")

class LibraryFile(json: JSONObject) {
    val id = json.text("id")
    val path = json.getString("path")
    val size = json.getLong("size")
    val mediaType = json.getString("mediaType")
    val sha256 = json.text("sha256")
    val missing = json.getBoolean("missing")
    val deleted = json.getBoolean("deleted")
    val url = json.text("url")
    val name = path.substringAfterLast('/')
    val available = !missing && !deleted && url != null

    val viewer = when {
        mediaType == "image/svg+xml" -> Viewer.Drawing
        mediaType == "application/pdf" -> Viewer.Pdf
        mediaType == "text/html" -> Viewer.Website
        mediaType in setOf("video/mp4", "video/quicktime", "video/webm") -> Viewer.Video
        mediaType.startsWith("image/") -> if (size <= largestImage) Viewer.Image else Viewer.Unsupported
        size > largestText -> Viewer.Unsupported
        mediaType == "text/markdown" -> Viewer.Markdown
        mediaType.startsWith("text/") || mediaType in textTypes -> Viewer.Text
        mediaType == "application/octet-stream" -> Viewer.Unknown
        else -> Viewer.Unsupported
    }
}

class LibraryItem(val source: JSONObject) {
    val entry = LibraryEntry(source.getJSONObject("entry"))
    val version = source.number("version")?.toInt()
    val files = source.items("files", ::LibraryFile).filter { !it.deleted }
    private val lead = source.text("lead")
    val opening = files.firstOrNull { it.path == lead } ?: files.firstOrNull()
    val pictures = files.filter { it.viewer == Viewer.Image || it.viewer == Viewer.Drawing }
        .takeIf { entry.contents?.kind == "gallery" && it.size > 1 }.orEmpty()

    fun keepingFiles(saved: LibraryItem): LibraryItem {
        val kept = saved.source.items("files") { it }.map { LibraryFile(it) to it }.filter { (file) -> file.available }
        val merged = source.items("files") { it }.map { json ->
            val file = LibraryFile(json)
            val held = if (file.deleted || file.available) null
                else kept.firstOrNull { (held) -> held.sha256 == file.sha256 }
                    ?: kept.firstOrNull { (held) -> if (held.id != null && file.id != null) held.id == file.id else held.path == file.path }
            held?.let { (held, heldJson) -> JSONObject(heldJson.toString()).put("path", file.path).put("id", file.id ?: held.id) } ?: json
        }
        return LibraryItem(JSONObject(source.toString()).put("files", JSONArray(merged)))
    }

    fun sameFiles(other: LibraryItem) = version == other.version && lead == other.lead &&
        files.map { listOf(it.path, it.sha256, it.url, it.missing) } == other.files.map { listOf(it.path, it.sha256, it.url, it.missing) }
}

fun readableText(bytes: ByteArray): String? {
    if (bytes.contains(0)) return null
    val text = runCatching { Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString() }.getOrNull()
    return text?.removePrefix("\uFEFF")
}

fun libraryRefusal(body: String?) = runCatching { JSONObject(body.orEmpty()).also { it.getString("reason") } }.getOrNull()

fun libraryItemUnavailable(body: String?) = libraryRefusal(body)?.getString("reason") == "LibraryItemUnavailable"
