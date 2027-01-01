package dev.fleetfrog.app.library

import dev.fleetfrog.app.urlEncoded
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.net.URI
import java.net.URLDecoder
import java.util.UUID

class SiteAddress(val host: String = UUID.randomUUID().toString() + ".invalid") {
    val origin = "https://$host"

    fun url(path: String) = origin + "/" + path.split("/").joinToString("/") { urlEncoded(it) }

    fun contains(url: String): Boolean {
        val address = runCatching { URI(url) }.getOrNull() ?: return false
        return address.scheme.equals("https", true) && address.rawAuthority.equals(host, true)
    }

    fun path(url: String): String? {
        if (!contains(url)) return null
        val encoded = URI(url).rawPath.orEmpty().removePrefix("/")
        val names = encoded.split("/").map { name ->
            val decoded = runCatching { URLDecoder.decode(name.replace("+", "%2B"), "UTF-8") }.getOrNull() ?: return null
            if (decoded == "." || decoded == ".." || decoded.any { it == '/' || it == '\\' || it == '\u0000' }) return null
            decoded
        }
        return names.joinToString("/")
    }
}

class SiteReply(val status: Int, val reason: String, val mediaType: String, val headers: Map<String, String>, val body: InputStream)

internal fun byteRange(header: String?, size: Long): LongRange? {
    val match = header?.let { Regex("""bytes=(\d+)-(\d*)""").matchEntire(it) } ?: return null
    val start = match.groupValues[1].toLongOrNull()?.takeIf { it < size } ?: return null
    val last = if (match.groupValues[2].isEmpty()) size - 1 else match.groupValues[2].toLongOrNull() ?: return null
    return if (last >= start) start..minOf(last, size - 1) else null
}

private class Limited(private val input: InputStream, private var left: Long) : InputStream() {
    override fun read(): Int = if (left <= 0) -1 else input.read().also { if (it >= 0) left-- }
    override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (left <= 0) return -1
        return input.read(bytes, offset, minOf(length.toLong(), left).toInt()).also { if (it > 0) left -= it }
    }
    override fun close() = input.close()
}

class SiteFiles(private val files: ItemFiles, private val drawing: String? = null) {
    val address = SiteAddress()
    @Volatile var failure: Exception? = null
        private set
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val policy = listOf("default-src 'none'", "script-src 'none'", "object-src 'none'", "form-action 'none'",
        "img-src ${address.origin} data:", "style-src ${address.origin} 'unsafe-inline'", "font-src ${address.origin} data:",
        "media-src ${address.origin}", "frame-src ${address.origin}", "base-uri ${address.origin}",
        "sandbox allow-same-origin").joinToString("; ")

    fun close() = scope.cancel()

    fun reply(method: String, url: String, range: String? = null): SiteReply {
        val path = address.path(url)
        if (method != "GET" || path == null) return missing()
        if (path.isEmpty() && drawing != null) {
            val page = drawingPage(address.url(drawing)).toByteArray()
            return reply(200, "text/html", page.size.toLong(), ByteArrayInputStream(page))
        }
        failure = null
        val file = find(path) ?: return missing()
        return try {
            val place = runBlocking(scope.coroutineContext) { files.open(file.path) }
            if (isPlaylist(file, place)) missing() else serve(file, place, range)
        } catch (error: Exception) {
            failure = error
            missing()
        }
    }

    fun folderAddress(url: String): String? {
        val path = address.path(url)?.takeIf { it.isNotEmpty() && !it.endsWith("/") && files.listed(it) == null } ?: return null
        if (find(path) == null) return null
        val parts = URI(url)
        return address.origin + parts.rawPath + "/" + parts.rawQuery?.let { "?$it" }.orEmpty() + parts.rawFragment?.let { "#$it" }.orEmpty()
    }

    private fun find(path: String): LibraryFile? {
        files.listed(path)?.let { return it }
        val folder = if (path.isEmpty() || path.endsWith("/")) path else "$path/"
        return files.listed(folder + "index.html") ?: files.listed(folder + "index.htm")
    }

    private fun serve(file: LibraryFile, place: File, header: String?): SiteReply {
        val range = byteRange(header, file.size) ?: return reply(200, file.mediaType, file.size, place.inputStream())
        val input = place.inputStream().apply { channel.position(range.first) }
        val length = range.last - range.first + 1
        return reply(206, file.mediaType, length, Limited(input, length),
            mapOf("Content-Range" to "bytes ${range.first}-${range.last}/${file.size}"))
    }

    private fun missing() = reply(404, "text/plain", 0, ByteArrayInputStream(ByteArray(0)))

    private fun reply(status: Int, mediaType: String, length: Long, body: InputStream, headers: Map<String, String> = emptyMap()) =
        SiteReply(status, when (status) { 200 -> "OK"; 206 -> "Partial Content"; else -> "Not Found" }, mediaType, headers + mapOf(
            "Accept-Ranges" to "bytes",
            "Content-Length" to length.toString(),
            "Content-Security-Policy" to policy,
            "X-Content-Type-Options" to "nosniff",
            "X-DNS-Prefetch-Control" to "off",
            "Referrer-Policy" to "no-referrer",
            "Cache-Control" to "no-store",
        ), body)

    private fun isPlaylist(file: LibraryFile, place: File): Boolean {
        val start = place.inputStream().use { input -> ByteArray(64).let { String(it, 0, input.read(it).coerceAtLeast(0), Charsets.UTF_8) } }
        return "mpegurl" in file.mediaType.lowercase() || start.trimStart { it.isWhitespace() || it == '\uFEFF' }.startsWith("#EXTM3U")
    }
}

private fun drawingPage(source: String) = """
    <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=8">
    <style>html,body{margin:0;min-height:100%;background:#fff}body{display:grid;place-items:center;min-height:100vh}
    img{width:100%;max-height:100vh;object-fit:contain}</style><img alt="" src="$source">
""".trimIndent()
