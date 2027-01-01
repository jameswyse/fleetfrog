package dev.fleetfrog.app.library.organise

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import dev.fleetfrog.app.library.LibraryEntry

internal const val longestDescription = 500
private const val longestName = 255

private fun allowedName(name: String) =
    name.length in 1..longestName && name.none { it == '/' || it == '\\' || it.isISOControl() } && name != "." && name != ".."

sealed class LibraryForm(shown: LibraryEntry) {
    var entry by mutableStateOf(shown)
        protected set
    var problem by mutableStateOf<String?>(null)
    var unanswered by mutableStateOf<LibraryChange?>(null)

    val resends get() = unanswered.let { it != null && it === change() }

    abstract fun change(): LibraryChange?

    protected fun resend(change: LibraryChange) = unanswered?.takeIf { it.steps.map(Any::toString) == change.steps.map(Any::toString) } ?: change
}

class EditForm(shown: LibraryEntry) : LibraryForm(shown) {
    var name by mutableStateOf(TextFieldValue(shown.name, TextRange(0,
        if (shown.folder == null && shown.name.lastIndexOf('.') > 0) shown.name.lastIndexOf('.') else shown.name.length)))
        private set
    var description by mutableStateOf(shown.description.orEmpty())
        private set
    var newerName by mutableStateOf<String?>(null)
        private set
    var newerDescription by mutableStateOf<String?>(null)
        private set

    var savedInParts = false
        private set

    private val typedName get() = if (name.text == entry.name) entry.name else name.text.trim()
    private val typedDescription get() = if (description == entry.description.orEmpty()) entry.description else description.trim().ifEmpty { null }
    val validName get() = typedName == entry.name || allowedName(typedName)

    fun type(value: TextFieldValue) {
        if (value.text != name.text) problem = null
        name = value
    }

    fun describe(text: String) {
        description = text.take(longestDescription)
        problem = null
    }

    fun useNewerName() {
        newerName?.let { type(TextFieldValue(it, TextRange(it.length))) }
        newerName = null
    }

    fun useNewerDescription() {
        newerDescription?.let(::describe)
        newerDescription = null
    }

    override fun change() = LibraryChange.edit(entry, typedName, typedDescription)?.let(::resend)

    fun settle(change: LibraryChange) {
        entry = change.applyTo(entry) ?: entry
        savedInParts = savedInParts || change() != null
    }

    fun differs(change: LibraryChange) = change()?.steps?.map(Any::toString) != change.steps.map(Any::toString)

    fun follow(latest: LibraryEntry) {
        val shown = entry
        val mine = typedName
        val described = typedDescription
        entry = latest
        unanswered = null
        newerName = latest.name.takeIf { it != shown.name && mine != shown.name && mine != it }
        newerDescription = latest.description.orEmpty().takeIf { it != shown.description.orEmpty() && described != shown.description && it != described.orEmpty() }
        if (mine == shown.name) name = TextFieldValue(latest.name)
        if (described == shown.description) description = latest.description.orEmpty()
    }
}
