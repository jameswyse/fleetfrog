package dev.fleetfrog.app.library.organise

import dev.fleetfrog.app.items
import dev.fleetfrog.app.library.LibraryEntry
import dev.fleetfrog.app.text
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

enum class LibraryAction { Pin, Unpin, Edit, Move, Archive, Restore, Trash }

sealed interface LibraryPlace {
    val json: JSONObject?

    data object Top : LibraryPlace { override val json = null }
    data class Folder(val id: String) : LibraryPlace { override val json get() = JSONObject().put("folder", id) }
    data class Project(val id: String) : LibraryPlace { override val json get() = JSONObject().put("project", id) }
}

data class LibraryChange(
    val id: String,
    val action: LibraryAction,
    val item: String,
    val name: String,
    val holdsItems: Boolean,
    val steps: List<JSONObject>,
    val place: String? = null,
    val undoes: String? = null,
    val accepted: List<String> = emptyList(),
) {
    constructor(json: JSONObject) : this(
        json.getString("id"), LibraryAction.valueOf(json.getString("action")), json.getString("item"), json.getString("name"),
        json.getBoolean("holdsItems"), json.items("steps") { it }, json.text("place"), json.text("undoes"),
        json.getJSONArray("accepted").let { ids -> List(ids.length()) { ids.getString(it) } },
    )

    val path = if (undoes == null) "/library/changes" else "/library/changes/undo"

    fun body() = JSONObject().put("change", id).apply {
        if (undoes == null) put("steps", JSONArray(steps)) else put("undo", undoes)
        if (accepted.isNotEmpty()) put("accepted", JSONArray(accepted))
    }

    fun saved() = JSONObject().put("id", id).put("action", action.name).put("item", item).put("name", name).put("holdsItems", holdsItems)
        .put("steps", JSONArray(steps)).put("place", place ?: JSONObject.NULL).put("undoes", undoes ?: JSONObject.NULL)
        .put("accepted", JSONArray(accepted))

    fun undo() = copy(id = newId(), steps = emptyList(), undoes = id, accepted = emptyList())

    fun failed(why: String): String {
        val item = "\"$name\""
        val task = if (undoes != null) "undo the change to $item" else if (action == LibraryAction.Trash) "move $item to Trash"
            else action.name.lowercase() + " " + item
        return "Couldn't $task." + if (why == unknownRefusal) "" else " $why"
    }

    val leavesLists = undoes == null && (action == LibraryAction.Archive || action == LibraryAction.Trash)

    fun applyTo(entry: LibraryEntry): LibraryEntry? {
        if (entry.id != item || undoes != null) return entry
        if (leavesLists) return null
        return entry.with {
            steps.forEach { step ->
                when (step.getString("_tag")) {
                    "Pin" -> put("pinned", step.getBoolean("pinned"))
                    "Rename" -> put("name", step.getString("name"))
                    "Describe" -> put("description", step.get("description"))
                }
            }
        }
    }

    companion object {
        private fun newId() = UUID.randomUUID().toString()

        private fun step(tag: String, entry: LibraryEntry) = JSONObject().put("_tag", tag).put("id", entry.id)

        private fun of(action: LibraryAction, entry: LibraryEntry, steps: List<JSONObject>, place: String? = null) =
            LibraryChange(newId(), action, entry.id, entry.name, entry.opensAsFolder, steps, place)

        fun pin(entry: LibraryEntry) = of(if (entry.pinned) LibraryAction.Unpin else LibraryAction.Pin, entry,
            listOf(step("Pin", entry).put("pinned", !entry.pinned)))

        fun archive(entry: LibraryEntry) = of(LibraryAction.Archive, entry, listOf(step("Archive", entry)))

        fun trash(entry: LibraryEntry) = of(LibraryAction.Trash, entry, listOf(step("Trash", entry)))

        fun restore(entry: LibraryEntry, to: LibraryPlace? = null, place: String? = null) =
            of(LibraryAction.Restore, entry, listOf(step("Unarchive", entry).apply { if (to != null) put("to", to.json ?: JSONObject.NULL) }), place)

        fun move(entry: LibraryEntry, to: LibraryPlace, place: String) = of(LibraryAction.Move, entry,
            listOf(step("Move", entry).put("to", to.json ?: JSONObject.NULL).put("was", entry.parent ?: JSONObject.NULL)), place)

        fun edit(entry: LibraryEntry, name: String, description: String?): LibraryChange? {
            val steps = listOfNotNull(
                step("Rename", entry).put("name", name).put("was", entry.name).takeIf { name != entry.name },
                step("Describe", entry).put("description", description ?: JSONObject.NULL).put("was", entry.description ?: JSONObject.NULL)
                    .takeIf { description != entry.description },
            )
            return if (steps.isEmpty()) null else of(LibraryAction.Edit, entry, steps)
        }
    }
}
