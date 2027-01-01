package dev.fleetfrog.app

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID

enum class Screen(val label: String, val path: String) {
    Fleet("Fleet", "/fleet"),
    Usage("Usage", "/usage"),
    Library("Library", "/library/recent"),
    Projects("Projects", "/projects"),
    Pulls("PRs", "/pull-requests");

    val title get() = if (this == Pulls) "Pull requests" else label

    companion object {
        fun last(saved: String?) = entries.firstOrNull { it.name == saved } ?: Fleet
        fun tabs(library: Boolean) = entries.filter { it != Library || library }
    }
}

fun agentName(tool: String) = Dashboard.agents.optString(tool, tool.replaceFirstChar { it.uppercase() })

fun instant(value: String?) = value?.let { runCatching { Instant.parse(it) }.getOrNull() }

class Limit(json: JSONObject) {
    val minutes = json.number("minutes")?.toInt()
    val name = json.text("name")
    val reset = instant(json.text("resetsAt"))
    val remaining = json.number("remaining")?.coerceIn(0.0, 100.0)
    fun whenReset(now: Instant) = reset?.let {
        val minutes = java.time.Duration.between(now, it).toMinutes()
        val hours = minutes / 60
        val rest = minutes % 60
        when {
            minutes < 1 -> "Resets now"
            minutes >= 1440 -> "Resets " + it.atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern(if (minutes < 8640) "EEEE" else "d MMM"))
            else -> "Resets in " + listOfNotNull(
                if (hours > 0) hours.toString() + if (hours == 1L) " hour" else " hours" else null,
                if (rest > 0) rest.toString() + if (rest == 1L) " minute" else " minutes" else null
            ).joinToString(" ")
        }
    }
    val label get() = if (name == null) duration else if (minutes == null) name else name + " · " + duration
    private val duration get() = when (minutes) {
        10080 -> "Weekly"
        1440 -> "Daily"
        null -> "Limit"
        else -> if (minutes % 60 == 0) (minutes / 60).toString() + " hours" else minutes.toString() + " minutes"
    }
}

sealed interface Entry {
    val id: String
    val title: String
}

class Plan(json: JSONObject, duplicates: Set<String>) : Entry {
    val tool = json.getString("tool")
    private val account = json.getInt("account")
    override val id = tool + "/" + account
    override val title = agentName(tool) + if (tool in duplicates) " " + account else ""
    val plan = json.text("plan")
    val windows = json.items("windows", ::Limit)
    val week = windows.firstOrNull { it.minutes == 10080 && it.name == null }
        ?: windows.filter { it.minutes == 10080 }.minByOrNull { it.remaining ?: Double.MAX_VALUE }
    val summary get() = week?.name?.let { title + " · " + it } ?: title
    val at = instant(json.text("readAt"))
}

class Amount(json: JSONObject) {
    val day = json.text("day")
    val tool = json.text("tool")
    val tokens = json.getDouble("tokens")
    val dollars = json.number("cost")
    val partial = (json.number("unpriced") ?: 0.0) > 0
    val sessions = json.optInt("sessions")
    fun value(cost: Boolean) = if (cost) dollars ?: 0.0 else tokens
}

class Agent(val amount: Amount, val totals: Totals) : Entry {
    override val id = "agent/" + amount.tool.orEmpty()
    override val title = agentName(amount.tool ?: "Other")
}

class Totals(json: JSONObject) : Entry {
    override val id = "totals"
    override val title = "Tokens by agent"
    val tokens = json.getDouble("tokens").toLong()
    val sessions = json.getInt("sessions")
    val pending = json.getInt("uncounted")
    val current = Amount(json)
    val previous = json.optJSONObject("previous")?.let(::Amount)
    val agents = json.items("agents", ::Amount)
    val daily = if (json.has("daily")) json.items("daily", ::Amount) else emptyList()
    val days = json.text("through")?.let { end ->
        (6L downTo 0L).map { java.time.LocalDate.parse(end).minusDays(it) }
    }.orEmpty()
}

class Session(json: JSONObject) : Entry {
    override val id = UUID.fromString(json.getString("id")).toString()
    val tool = json.getString("tool")
    val agent = agentName(tool)
    val machine = json.getString("machine")
    override val title = json.text("title")?.takeIf { it.isNotBlank() } ?: agent + " session"
    val at = instant(json.text("activeAt"))
}

class Project(json: JSONObject) : Entry {
    override val id = UUID.fromString(json.getString("id")).toString()
    override val title = json.getString("name")
    val icon = json.text("icon")
    val group = json.text("groupId")
    val problems = json.getInt("problems")
    val repositories = json.getInt("repositories")
}

class Problem(json: JSONObject) : ProjectRow {
    val status = json.text("status")
    override val id = json.getString("id")
    val title = json.getString("title")
    val description = json.text("description")
    val workaround = json.text("workaround")
    val reports = json.getInt("reports")
    val reported = instant(json.text("reportedAt"))
    val descriptions = if (json.has("descriptionBlocks")) json.items("descriptionBlocks", ::MessageBlock) else emptyList()
    val workarounds = if (json.has("workaroundBlocks")) json.items("workaroundBlocks", ::MessageBlock) else emptyList()
}

class Checkout(json: JSONObject) {
    val machine = json.getString("machine")
    val status = json.text("state")
    val session = json.optJSONObject("session")?.let(::Session)
}

enum class PullFilter(val label: String) { All("All"), Review("Review"), Blocked("Blocked") }

fun pullPath(page: Int, filter: PullFilter, query: String, details: Boolean) = buildString {
    append(Screen.Pulls.path)
    append("?page=").append(page)
    if (details) {
        append("&filter=").append(filter.name.lowercase())
        if (query.isNotBlank()) append("&q=").append(urlEncoded(query.trim()))
    }
}

class Reviewers(json: JSONObject) {
    private fun JSONObject.names(key: String) = getJSONArray(key).let { rows -> List(rows.length()) { rows.getString(it) } }
    val approved = json.names("approved")
    val changes = json.names("changesRequested")
    val waiting = json.names("awaitingReview")
    val partial = json.getBoolean("partial")
}

class Pull(json: JSONObject) : Entry, ProjectRow {
    val opened = instant(json.text("openedAt"))
    val readAt = instant(json.text("readAt"))
    val comments = json.number("comments")?.toInt()
    val reviewers = json.optJSONObject("reviewers")?.let(::Reviewers)
    private val decision = json.text("reviewDecision")
    private val merge = json.text("mergeStateStatus")
    val additions = json.number("additions")?.toInt()
    val deletions = json.number("deletions")?.toInt()
    val updated = instant(json.text("updatedAt"))
    val copies = if (json.has("copies")) json.items("copies", ::Checkout) else emptyList()
    val status = json.text("status")
    override val id = json.getString("label") + " #" + json.getInt("number")
    override val title = json.getString("title")
    val section = json.text("section")
    val author = json.text("author")
    val branch = json.getString("branch")
    val checks = json.text("checks")
    val actions = json.text("actions")
    val summaryCheck = when {
        checks == null && actions == null && updated == null -> "unavailable"
        checks == "FAILURE" || checks == "ERROR" -> checks
        actions == "failed" -> actions
        checks == "PENDING" || checks == "EXPECTED" -> checks
        actions == "running" -> actions
        checks == "SUCCESS" -> checks
        else -> actions ?: checks
    }
    val stale = json.getBoolean("stale")
    val state = when {
        json.getBoolean("draft") -> "Draft"
        status == "changes-requested" -> "Changes requested"
        status == "conflicts" -> "Merge conflicts"
        status == "blocked" -> "Blocked"
        status == "behind" -> "Behind base"
        status == "unknown" -> "Merge state unknown"
        status == "approved" -> "Approved"
        status == "ready" -> "Ready to merge"
        status == "awaiting-review" -> "Awaiting review"
        status == "your-review" || section == "review" -> "Review requested"
        else -> "Open"
    }
    val headline = if (section == "review" && state != "Review requested") "$state · Review requested" else state
    val mergeStatus = buildList {
        if (state == "Draft" || merge == "DRAFT") add("Still a draft")
        val blocked = merge == "BLOCKED" || status == "blocked"
        if (blocked) when (summaryCheck) {
            "FAILURE", "ERROR" -> add("Checks failed")
            "failed" -> add("Actions failed")
            "EXPECTED" -> add("Checks pending")
            "PENDING" -> add("Checks running")
            "running" -> add("Actions running")
        }
        if (merge == "DIRTY" || status == "conflicts") add("Merge conflicts")
        if (merge == "BEHIND" || status == "behind") add("Branch behind base")
        if (merge == "HAS_HOOKS") add("Merge hooks required")
        if (decision == "CHANGES_REQUESTED" || status == "changes-requested") {
            val changes = reviewers?.changes.orEmpty()
            if (changes.isEmpty()) add("Changes requested")
            else changes.forEach { add("$it requested changes") }
        }
        if (decision == "REVIEW_REQUIRED" || status == "awaiting-review") add("Review required")
        if (isEmpty() && blocked) add("Merge blocked on GitHub")
    }.takeIf { it.isNotEmpty() }?.joinToString(". ", postfix = ".")

    val checkResults: List<String?> = listOfNotNull(checks, actions?.takeUnless {
        when (checks) {
            "SUCCESS" -> it == "passed"
            "FAILURE", "ERROR" -> it == "failed"
            "PENDING", "EXPECTED" -> it == "running"
            else -> false
        }
    }).ifEmpty { listOf(summaryCheck) }
    val url = json.text("url")?.takeIf { it.startsWith("https://github.com/") }
    val checksUrl = url?.substringBefore('#')?.substringBefore('?')?.trimEnd('/')?.plus("/checks")
}

class WorkPage(json: JSONObject, screen: Screen) {
    val groups = if (json.has("groups")) json.items("groups", ::FleetGroup) else emptyList()
    val partial = json.optBoolean("partial")
    val total = json.optInt("total")
    val rows: List<Entry> = when (screen) {
        Screen.Usage -> {
            val duplicates = json.items("plans") { it.getString("tool") }
                .groupingBy { it }.eachCount().filterValues { it > 1 }.keys
            val totals = Totals(json)
            listOf(totals) + totals.agents.map { Agent(it, totals) } + json.items("plans") { Plan(it, duplicates) }
        }
        Screen.Projects -> json.items("projects", ::Project).sortedBy { entry -> groups.indexOfFirst { it.id == entry.group }.let { if (it < 0) groups.size else it } }
        Screen.Pulls -> json.items("rows", ::Pull)
        Screen.Fleet, Screen.Library -> error("This tab has its own reader")
    }
}

sealed interface Turn { val ordinal: Int }

fun webHref(address: String?) = address?.takeIf { it.startsWith("https://") || it.startsWith("http://") }

data class Span(val text: String, val style: String? = null, val href: String? = null) {
    constructor(json: JSONObject) : this(json.getString("text"), json.text("style"), webHref(json.text("href")))
}

data class MessageBlock(
    val kind: String,
    val spans: List<Span> = emptyList(),
    val marker: String? = null,
    val depth: Int = 0,
    val rows: List<List<String>> = emptyList(),
    val level: Int? = null,
) {
    constructor(json: JSONObject) : this(
        json.getString("kind"), json.items("spans", ::Span), json.text("marker"), json.optInt("depth").coerceIn(0, 5),
        json.optJSONArray("rows")?.let { rows -> List(rows.length()) { index ->
            val row = rows.getJSONArray(index)
            List(row.length()) { row.getString(it) }
        } }.orEmpty(),
    )
}

class Message(json: JSONObject) : Turn {
    val blocks = if (json.has("blocks")) json.items("blocks", ::MessageBlock) else emptyList()
    override val ordinal = json.getInt("ordinal")
    val speaker = json.getString("speaker")
    val sender = json.text("senderTool")?.let(::agentName) ?: json.text("sender")
    val text = json.getString("text")
    val truncated = json.getBoolean("truncated")
}

class Step(override val ordinal: Int, val name: String, val summary: String, val failed: Boolean) : Turn {
    constructor(json: JSONObject) : this(json.getInt("ordinal"), json.getString("name"),
        json.getString("summary"), json.getBoolean("failed"))
}

class Reading(val session: Session) {
    val scroll = androidx.compose.foundation.lazy.LazyListState()
    val conversation = androidx.compose.runtime.mutableStateOf(Conversation(emptyList(), 0, null, false))

    private var completedRefresh: Int? = null

    suspend fun refresh(version: Int, from: Int, read: suspend (Int) -> Conversation) {
        if (completedRefresh == version) return
        conversation.value = conversation.value.refreshed(from, read)
        completedRefresh = version
    }
}

data class Conversation(val messages: List<Turn>, val next: Int?, val previous: Int?, val canJump: Boolean) {
    constructor(json: JSONObject) : this(
        (json.items("messages", ::Message) + if (json.has("steps")) json.items("steps", ::Step) else emptyList()).sortedBy { it.ordinal },
        json.number("next")?.toInt(), json.number("previous")?.toInt(), json.optBoolean("canJump")
    )

    suspend fun refreshed(from: Int, read: suspend (Int) -> Conversation): Conversation {
        val page = read(from)
        val before = messages.takeWhile { it.ordinal < from }
        val after = page.next?.let { cursor -> messages.takeLastWhile { it.ordinal >= cursor } }.orEmpty()
        if (after.isNotEmpty() && next == null) {
            val tail = read(after.last().ordinal)
            return tail.copy(messages = before + page.messages + after.dropLast(1) + tail.messages, previous = previous)
        }
        return page.copy(messages = before + page.messages + after, previous = previous,
            next = if (after.isEmpty()) page.next else next)
    }
}

suspend fun Hub.messages(session: Session, start: Int?, backwards: Boolean): Conversation {
    var cursor = start
    while (true) {
        currentCoroutineContext().ensureActive()
        val path = if (backwards) "ending/" + (cursor ?: "latest") else requireNotNull(cursor).toString()
        val page = Conversation(request("/sessions/" + session.id + "/" + path))
        val following = (if (backwards) page.previous else page.next) ?: return page
        if (cursor != null) check(if (backwards) following < cursor else following > cursor)
        if (page.messages.isNotEmpty()) return page
        cursor = following
    }
}
