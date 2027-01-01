package dev.fleetfrog.app.library.comments

import androidx.compose.runtime.mutableStateMapOf
import dev.fleetfrog.app.library.hex
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID

data class CommentDraft(val text: String, val id: String = UUID.randomUUID().toString())

private fun fileName(origin: String) = hex(MessageDigest.getInstance("SHA-256").digest(origin.toByteArray()))

class CommentDrafts(private val folder: File, origin: String, private val scope: CoroutineScope) {
    private val place = File(folder, fileName(origin))
    private val drafts = mutableStateMapOf<String, CommentDraft>()

    suspend fun load() {
        val saved = withContext(files) {
            runCatching {
                val json = JSONObject(place.readText())
                json.keys().asSequence().associateWith { item -> json.getJSONObject(item).let { CommentDraft(it.getString("text"), it.getString("id")) } }
            }.getOrDefault(emptyMap())
        }
        drafts.putAll(saved)
    }

    operator fun get(item: String) = drafts[item] ?: CommentDraft("")

    fun write(item: String, text: String) = keep(item, (drafts[item] ?: CommentDraft("")).copy(text = text))

    fun keep(item: String, draft: CommentDraft?) {
        if (draft == null) drafts.remove(item) else drafts[item] = draft
        val now = drafts.filterValues { it.text.isNotEmpty() }
        scope.launch(files) { runCatching { save(now) } }
    }

    private fun save(now: Map<String, CommentDraft>) {
        if (now.isEmpty()) {
            place.delete()
            return
        }
        if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException()
        val written = File(folder, place.name + ".new")
        written.writeText(JSONObject().apply {
            now.forEach { (item, draft) -> put(item, JSONObject().put("id", draft.id).put("text", draft.text)) }
        }.toString())
        written.renameTo(place)
    }

    companion object {
        private val files = Dispatchers.IO.limitedParallelism(1)

        suspend fun keepOnly(folder: File, origins: List<String>) = withContext(files) {
            val known = origins.map(::fileName)
            folder.listFiles().orEmpty().filter { it.name !in known }.forEach(File::delete)
        }
    }
}
