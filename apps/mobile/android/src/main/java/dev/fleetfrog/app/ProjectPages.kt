package dev.fleetfrog.app

import org.json.JSONObject
import java.net.URI

fun JSONObject.webLink(): String? = text("url")?.takeIf { url ->
    val link = runCatching { URI(url) }.getOrNull()
    link?.scheme == "https" && link.host != null && link.userInfo == null
}

enum class ProjectSection(val title: String, val path: String) {
    Repos("Repos", "repos"),
    Pulls("Pull requests", "pull-requests"),
    Open("Open problems", "problems"),
    Problems("Problems", "problems"),
    Workarounds("Workarounds", "workarounds");

    fun page(number: Int) = "/$path?page=$number" + if (this == Open) "&status=open" else ""
}

sealed interface ProjectContent

class ProjectOverview(json: JSONObject) : ProjectContent {
    val links = json.items("links", ::ProjectLink)
    val problem = json.optJSONObject("openProblem")?.let(::Problem)
    private val counts = json.getJSONObject("counts")
    val open = counts.getInt("openProblems")
    val tiles = listOf(
        ProjectSection.Repos to counts.getInt("repositories"),
        ProjectSection.Pulls to if (json.getBoolean("pullRequestsPartial") || counts.isNull("pullRequests")) null else counts.getInt("pullRequests"),
        ProjectSection.Problems to counts.getInt("problems"),
        ProjectSection.Workarounds to counts.getInt("workarounds"),
    )
}

sealed interface ProjectRow {
    val id: String
}

class ProjectPage(json: JSONObject, section: ProjectSection, val number: Int = 0) : ProjectContent {
    val total = json.getInt("total")
    val partial = section == ProjectSection.Pulls && json.getBoolean("partial")
    val rows: List<ProjectRow> = when (section) {
        ProjectSection.Repos -> json.items("rows", ::Repo)
        ProjectSection.Pulls -> json.items("rows", ::Pull)
        else -> json.items("rows", ::Problem)
    }
    val lastPage = (total - 1).coerceAtLeast(0) / 50
}

class Repo(json: JSONObject) : ProjectRow {
    override val id = json.getString("repository")
    val name = json.getString("label")
    val url = json.webLink()
    val defaultBranch = json.text("defaultBranch")
    val copies = json.items("copies", ::RepoCopy)
}

class RepoCopy(json: JSONObject) {
    val machine = json.getString("machine")
    val online = json.getBoolean("online")
    val path = json.getString("path")
    val branch = json.text("branch")
    val observed = instant(json.getString("observedAt"))
    val state = when {
        json.getBoolean("unavailable") -> "Unavailable"
        json.getBoolean("archived") -> "Archived"
        else -> buildList {
            val conflicts = json.number("conflicts")?.toInt()
            val ahead = json.number("ahead")?.toInt()
            val behind = json.number("behind")?.toInt()
            val dirty = if (json.isNull("dirty")) null else json.getBoolean("dirty")
            if (conflicts != null && conflicts > 0) add(if (conflicts == 1) "1 conflict" else "$conflicts conflicts")
            if (dirty == true) add("Uncommitted changes")
            if (ahead != null && ahead > 0) add("$ahead to push")
            if (behind != null && behind > 0) add("$behind to pull")
            if (isEmpty() && dirty == false) {
                add(if (ahead == 0 && behind == 0 && conflicts == 0) "Up to date" else "No uncommitted changes")
            }
        }.joinToString(" · ").ifEmpty { "Status unavailable" }
    }
}
