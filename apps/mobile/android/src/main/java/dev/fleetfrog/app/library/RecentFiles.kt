package dev.fleetfrog.app.library

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.instant
import dev.fleetfrog.app.items
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

class LibraryActivity private constructor(val at: Instant, val why: String, val entries: List<LibraryEntry>, val id: String) {
    private constructor(at: Instant, why: String, entries: List<LibraryEntry>) : this(at, why, entries, "$why/$at/${entries.firstOrNull()?.id}")
    constructor(json: JSONObject) : this(requireNotNull(instant(json.getString("at"))), json.getString("why"), json.items("entries", ::LibraryEntry))

    fun edit(change: (LibraryEntry) -> LibraryEntry?) =
        entries.mapNotNull(change).takeIf { it.isNotEmpty() }?.let { LibraryActivity(at, why, it, id) }

    val groupName = "${entries.size} " + if (entries.all { it.contents?.kind == "image" }) "images" else "files"
}

class RecentPeriod(val title: String, val rows: List<LibraryActivity>)

fun recentPeriods(rows: List<LibraryActivity>, today: LocalDate, zone: ZoneId): List<RecentPeriod> =
    rows.groupBy { row ->
        when (ChronoUnit.DAYS.between(row.at.atZone(zone).toLocalDate(), today)) {
            in Long.MIN_VALUE..0 -> "Today"
            1L -> "Yesterday"
            in 2..7 -> "Previous 7 days"
            in 8..30 -> "Previous 30 days"
            else -> "Earlier"
        }
    }.map { (title, matching) -> RecentPeriod(title, matching) }

class RecentFiles {
    var rows by mutableStateOf<List<LibraryActivity>?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var expanded by mutableStateOf(emptySet<String>())
        private set
    private var generation = 0
    val scroll = LazyListState()
    val newest get() = rows?.firstNotNullOfOrNull { row -> row.entries.firstOrNull { it.contents != null } }

    fun toggle(group: LibraryActivity) {
        expanded = if (group.id in expanded) expanded - group.id else expanded + group.id
    }

    fun edit(change: (LibraryEntry) -> LibraryEntry?) { rows = rows?.mapNotNull { it.edit(change) } }

    suspend fun reload(read: suspend () -> JSONObject) {
        val current = ++generation
        problem = null
        try {
            val latest = read().items("rows", ::LibraryActivity).filter { it.entries.isNotEmpty() }
            if (generation == current) rows = latest
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (generation != current) return
            if ((error as? HubProblem)?.expired == true) rows = null
            problem = failure(error)
        }
    }
}
