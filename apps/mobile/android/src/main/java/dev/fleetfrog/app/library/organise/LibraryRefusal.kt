package dev.fleetfrog.app.library.organise

import dev.fleetfrog.app.items
import dev.fleetfrog.app.text
import org.json.JSONObject

internal const val unknownRefusal = "Couldn't change the Library."
internal const val lostReply = "Couldn't change the Library. Check your connection and try again."
internal const val changedItem = "This file or folder has changed. Refresh the Library and try again."
internal const val chooseFolder = "Choose an available folder."

class MoveBack(json: JSONObject) {
    val project = json.getString("project")
    private val to = json.getJSONObject("to")
    val folder: String = to.getString("folder")
    val place: String = to.getJSONArray("path").let { it.getString(it.length() - 1) }
}

sealed interface LibraryRefusal {
    val message: String

    class Told(override val message: String) : LibraryRefusal
    class Changed(override val message: String, val name: String? = null) : LibraryRefusal
    class NoFolder(override val message: String) : LibraryRefusal
    class Share(override val message: String, val clients: List<String>) : LibraryRefusal
    class AnotherProject(override val message: String, val back: MoveBack?) : LibraryRefusal
    data object ReadOnly : LibraryRefusal { override val message = "Connect again to organise the Library." }

    companion object {
        fun from(json: JSONObject?, change: LibraryChange): LibraryRefusal =
            runCatching { json?.let { parse(it, change) } }.getOrNull() ?: Told(unknownRefusal)

        private fun parse(json: JSONObject, change: LibraryChange): LibraryRefusal? {
            val undoing = change.undoes != null
            val reason = json.getString("reason")
            if (undoing && change.action == LibraryAction.Trash && reason in setOf("NotFound", "FolderGone", "NameTaken", "NotInThisState")) {
                return Told("Couldn't undo. Restore \"${change.name}\" from the Trash in the dashboard.")
            }
            return when (reason) {
                "SignInAgain" -> ReadOnly
                "NotAllowed" -> Told("Access denied. Check which account you're using.")
                "ConfirmSharing" -> {
                    val clients = json.items("clients") { it }
                    val items = json.items("items") { it.getString("name") }
                    val names = clients.joinToString(", ") { it.text("label") ?: "Unnamed client" }
                    Share("$names will gain access to ${items.singleOrNull() ?: "${items.size} items"}.", clients.map { it.getString("id") })
                }
                "ChangedSince" -> {
                    val names = json.items("entries") { it.getString("name") }
                    Changed(when {
                        !undoing -> changedItem
                        names.size == 1 -> "\"${names[0]}\" has changed since, so this can't be undone. Move or rename it yourself instead."
                        else -> "These items have changed since, so this can't be undone. Move or rename them individually. ${names.joinToString(", ")}."
                    }, names.singleOrNull())
                }
                "DeletedSince" -> {
                    val names = json.items("entries") { it.getString("name") }
                    Told(if (names.size == 1) "\"${names[0]}\" is no longer in the Trash, so this can't be undone."
                        else "These items are no longer in the Trash, so this can't be undone. ${names.joinToString(", ")}.")
                }
                "InAnotherProject" -> {
                    val entries = json.items("entries") { it }
                    val only = entries.singleOrNull() ?: return AnotherProject(
                        "Undo can't move these items back to another project. Move them one at a time to check who can open them.", null)
                    val back = MoveBack(only)
                    AnotherProject("Undo can't move ${only.getString("name")} back to ${back.project}. " +
                        "Move it there yourself to check who can open it.", back.takeIf { only.getString("id") == change.item })
                }
                "NameTaken" -> "This folder already contains \"${json.getString("name")}\". Choose a different name or location.".let {
                    if (change.action == LibraryAction.Restore) NoFolder(it) else Told(it)
                }
                "FolderGone", "FileNeedsFolder" -> NoFolder(chooseFolder)
                "InsideItself" -> Told("Choose a location outside this folder.")
                "KeptTogether" -> Told("\"${json.getString("name")}\" is already kept together. Choose another folder or turn off Keep together.")
                "ProjectFolder" -> Told("Manage this folder from Projects.")
                "NotFound", "NotInThisState", "LibraryItemUnavailable" -> Told(changedItem)
                else -> null
            }
        }
    }
}
