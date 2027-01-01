package dev.fleetfrog.app.library

import org.json.JSONArray
import org.json.JSONObject

private const val longestQuery = 240

enum class LibraryKind(val label: String, vararg val kinds: String) {
    Documents("Documents", "document"),
    Tasks("Task lists", "tasks"),
    Images("Images", "image", "gallery"),
    Video("Video", "video"),
    Models("3D models", "model"),
    Websites("Websites", "website"),
    Files("Other files", "file"),
}

data class LibrarySearch(val words: String, val kind: LibraryKind?) {
    fun body(cursor: String?) = JSONObject().apply {
        if (words.isNotEmpty()) put("q", words)
        if (kind != null) put("kinds", JSONArray(kind.kinds))
        if (cursor != null) put("after", cursor)
    }

    companion object {
        fun from(text: String, kind: LibraryKind?): LibrarySearch? {
            val words = text.replace("\u0000", "").trim().take(longestQuery).trim()
            return if (words.isEmpty() && kind == null) null else LibrarySearch(words, kind)
        }
    }
}
