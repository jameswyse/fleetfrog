package dev.fleetfrog.app

import android.net.Uri
import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.ui.res.painterResource
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.CancellationException
import java.text.NumberFormat
import java.time.Instant

@Composable
fun Workspace(model: FleetModel, hub: Hub, open: (Uri) -> Unit) {
    var screen by rememberSaveable { mutableStateOf(Screen.Fleet) }
    var widgetRefresh by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(model.usageRequest) {
        if (model.usageRequest > 0) {
            screen = Screen.Usage
            widgetRefresh++
            model.consumedUsage()
        }
    }
    val destinations = listOf(R.drawable.fleet, R.drawable.usage, R.drawable.sessions, R.drawable.projects, R.drawable.pulls)
    val tabs = rememberSaveableStateHolder()
    if (model.expired) {
        FleetBrowser(model, open)
        return
    }
    BackHandler(screen != Screen.Fleet) { screen = Screen.Fleet }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val rail = maxWidth >= 840.dp
        Row {
            if (rail) NavigationRail {
                Screen.entries.forEachIndexed { index, item ->
                    NavigationRailItem(selected = screen == item, onClick = { screen = item },
                        icon = { Icon(painterResource(destinations[index]), null) }, label = { Text(item.label) })
                }
            }
            Column(Modifier.weight(1f)) {
                Box(Modifier.weight(1f)) {
                    tabs.SaveableStateProvider(screen.name) {
                        if (screen == Screen.Fleet) FleetBrowser(model, open)
                        else WorkBrowser(screen, hub, model, widgetRefresh, open)
                    }
                }
                if (!rail) NavigationBar {
                    Screen.entries.forEachIndexed { index, item ->
                        NavigationBarItem(selected = screen == item, onClick = { screen = item },
                            icon = { Icon(painterResource(destinations[index]), null) }, label = { Text(item.label) })
                    }
                }
            }
        }
    }
}

@Composable
private fun Retry(problem: String, retry: () -> Unit) {
    Column(Modifier.padding(16.dp)) {
        Text(problem)
        TextButton(retry) { Text("Try again") }
    }
}

private fun failure(error: Exception) = (error as? HubProblem)?.message ?: "Can't reach the hub. Check your connection."

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkBrowser(screen: Screen, hub: Hub, model: FleetModel, widgetRefresh: Int, open: (Uri) -> Unit) {
    var selection by rememberSaveable { mutableStateOf<String?>(null) }
    var page by rememberSaveable { mutableIntStateOf(0) }
    var refresh by rememberSaveable { mutableIntStateOf(0) }
    var result by remember(page) { mutableStateOf<WorkPage?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }

    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    var opened by rememberSaveable { mutableIntStateOf(0) }
    var refreshedDetail by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(page, refresh, widgetRefresh, lifecycle) {
        if (lifecycle != Lifecycle.State.RESUMED) return@LaunchedEffect
        if (screen == Screen.Usage && widgetRefresh != opened) {
            selection = null
            opened = widgetRefresh
        }
        loading = true
        problem = null
        try {
            val path = screen.path + if (screen == Screen.Pulls) "?page=" + page else ""
            val data = WorkPage(hub.request(path), screen)
            if (screen == Screen.Usage) model.saveLimits(hub, data)
            if (refresh != refreshedDetail) {
                if (screen == Screen.Sessions) model.conversation = null
                refreshedDetail = refresh
            }
            result = data
            if (data.rows.none { it.id == selection } &&
                (screen != Screen.Sessions || model.conversation?.session?.id != selection)) selection = null
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if ((error as? HubProblem)?.expired == true) {
                result = null
                selection = null
                model.reload()
            }
            problem = failure(error)
        } finally {
            loading = false
        }
    }
    val data = result
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        val reading = model.conversation?.session?.takeIf {
            screen == Screen.Sessions && (selection == it.id || (wide && selection == null))
        }
        val item = data?.rows?.firstOrNull { it.id == (selection ?: reading?.id) }
            ?: reading ?: if (wide) data?.rows?.firstOrNull() else null
        val detail = !wide && item != null
        fun closeDetail() {
            if (screen == Screen.Sessions) model.conversation = null
            selection = null
        }
        BackHandler(selection != null) { closeDetail() }
        Scaffold(topBar = {
            TopAppBar(title = { Text(if (detail) heading(item) else screen.title, maxLines = 1) },
                navigationIcon = {
                    if (detail) IconButton({ closeDetail() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back to " + screen.title)
                    }
                }, actions = {
                    IconButton({ refresh++ }, enabled = !loading) { Icon(Icons.Default.Refresh, "Refresh") }
                })
        }) { padding ->
            Column(Modifier.padding(padding)) {
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                problem?.let { Retry(it) { refresh++ } }
                if (data == null) return@Column
                Row(Modifier.fillMaxSize()) {
                    if (!detail) LazyColumn(if (wide) Modifier.width(330.dp) else Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
                        if (data.rows.isEmpty()) item {
                            Note(if (data.partial) "No pull requests to show" else "No " + screen.title.lowercase())
                        }
                        if (data.rows.firstOrNull() is Plan) item { SectionTitle("Weekly limits") }
                        itemsIndexed(data.rows) { index, entry ->
                            val top = if (index == 0 || entry is Totals) 12.dp else 0.dp
                            val bottom = if (index == data.rows.lastIndex || data.rows.getOrNull(index + 1) is Totals) 12.dp else 0.dp
                            if (entry is Totals) SectionTitle("Last 7 days · UTC")
                            val selected = wide && item == entry
                            val action = { selection = entry.id }
                            val target = if (wide) Modifier.selectable(selected, onClick = action)
                                else Modifier.clickable(onClick = action)
                            ListItem(headlineContent = { Summary(entry) },
                                colors = ListItemDefaults.colors(containerColor = if (selected)
                                    MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainer),
                                trailingContent = { if (selected) Icon(Icons.Default.Check, null) },
                                modifier = Modifier.clip(RoundedCornerShape(top, top, bottom, bottom)).then(target))
                        }
                        if (page > 0) item { TextButton({ selection = null; page-- }) { Text("Previous page") } }
                        if ((page + 1) * 50 < data.total) item { TextButton({ selection = null; page++ }) { Text("Next page") } }
                    }
                    if (wide) VerticalDivider()
                    if (item != null) key(item.id, refreshedDetail) {
                        Column(Modifier.weight(1f).fillMaxHeight().padding(horizontal = 16.dp)) {
                            if (wide) Text(heading(item), Modifier.padding(vertical = 14.dp),
                                style = MaterialTheme.typography.headlineMedium)
                            when (item) {
                                is Session -> ConversationReader(hub, item, model)
                                is Project -> key(item) { Problems(hub, item) }
                                else -> Details(item, open)
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun heading(entry: Entry?) = when (entry) {
    is Session -> "Conversation"
    is Pull -> entry.id
    else -> entry?.title.orEmpty()
}

@Composable
private fun Note(text: String) {
    Text(text, Modifier.padding(vertical = 4.dp), style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun LimitRow(title: String, window: Limit?) {
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        val amount = window?.remaining
        if (amount != null && window.reset?.isAfter(Instant.now()) != false) {
            val ink = if (amount <= 10) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.primary
            Text(NumberFormat.getPercentInstance().apply { maximumFractionDigits = 1 }.format(amount / 100) + " left",
                color = if (amount <= 10) ink else MaterialTheme.colorScheme.onSurface)
            LinearProgressIndicator(progress = { amount.toFloat() / 100 }, color = ink, modifier = Modifier.fillMaxWidth())
            window.whenReset?.let { Note("Resets " + it) }
        } else Note(if (window == null) "See limits" else "Waiting for an update")
    }
}

private fun relative(time: Instant) = DateUtils.getRelativeTimeSpanString(
    time.toEpochMilli(), System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()

@Composable
private fun Summary(entry: Entry) {
    Column {
        when (entry) {
            is Plan -> LimitRow(entry.summary, entry.week)
            is Totals -> {
                Text(android.icu.text.CompactDecimalFormat.getInstance(java.util.Locale.getDefault(), android.icu.text.CompactDecimalFormat.CompactStyle.SHORT).format(entry.tokens) + " tokens", style = MaterialTheme.typography.titleMedium)
                Note(entry.sessions.toString() + " sessions")
                if (entry.pending > 0) Note("Still counting " + entry.pending + " sessions")
            }
            is Session -> {
                Text(entry.title, maxLines = 2)
                Note(entry.agent + " · " + entry.machine)
                entry.at?.let { Note(relative(it)) }
            }
            is Project -> {
                Text(entry.title)
                if (entry.problems > 0) Note(entry.problems.toString() + if (entry.problems == 1) " open problem" else " open problems")
            }
            is Pull -> {
                Text(entry.title, maxLines = 2)
                Note(entry.id)
                if (entry.state != "Open") Text(entry.state, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

@Composable
private fun Details(entry: Entry, open: (Uri) -> Unit) {
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        when (entry) {
            is Plan -> {
                entry.plan?.let { Note(it) }
                entry.windows.forEach { LimitRow(it.label, it) }
                entry.at?.let { Note("Updated " + relative(it)) }
            }
            is Totals -> entry.agents.forEach { (name, tokens) ->
                ListItem(headlineContent = { Text(name) },
                    supportingContent = { Text(NumberFormat.getIntegerInstance().format(tokens)) })
            }
            is Pull -> {
                Text(entry.title, style = MaterialTheme.typography.titleLarge)
                Text(entry.state)
                entry.author?.let { Text("Author: " + it) }
                Text("Branch: " + entry.branch)
                entry.checks?.let { Text("Checks: " + it) }
                if (entry.stale) Note("Reading out of date")
                entry.url?.let { url -> Button({ open(url) }) { Text("Open on GitHub") } }
            }
            else -> Unit
        }
    }
}

@Composable
private fun ConversationReader(hub: Hub, session: Session, model: FleetModel) {
    val reading = remember {
        model.conversation?.takeIf { it.session.id == session.id } ?: Reading(session)
    }
    SideEffect { model.conversation = reading }
    val messages = reading.messages
    var next by reading.next
    var request by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(request) {
        if (request == 0 && messages.isNotEmpty() || next == null) {
            loading = false
            return@LaunchedEffect
        }
        val from = next ?: return@LaunchedEffect
        loading = true
        problem = null
        try {
            val batch = hub.messages(session, from)
            messages.addAll(batch.messages)
            next = batch.next
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            problem = failure(error)
        } finally { loading = false }
    }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text(session.title, style = MaterialTheme.typography.titleLarge)
            Note(session.agent + " · " + session.machine)
        }
        items(messages) { message ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    Text(if (message.speaker == "user") "You" else session.agent,
                        style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                    SelectionContainer { Text(message.text, Modifier.padding(top = 8.dp)) }
                    if (message.truncated) Note("Message shortened")
                }
            }
        }
        item {
            when {
                loading -> LinearProgressIndicator()
                problem != null -> Retry(problem.orEmpty()) { request++ }
                next != null -> TextButton({ request++ }) { Text("Read more") }
                messages.isEmpty() -> Note("No messages")
            }
        }
    }
}

@Composable
private fun Problems(hub: Hub, project: Project) {
    var issues by remember { mutableStateOf<List<Problem>?>(null) }
    var more by remember { mutableIntStateOf(0) }
    var problem by remember { mutableStateOf<String?>(null) }
    var request by remember { mutableIntStateOf(0) }
    LaunchedEffect(request) {
        problem = null
        try {
            val page = hub.request("/projects/" + project.id)
            issues = page.items("problems", ::Problem)
            more = page.getInt("more")
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            problem = failure(error)
        }
    }
    LazyColumn {
        item {
            Note(project.repositories.toString() + if (project.repositories == 1) " repo" else " repos")
            when {
                problem != null -> Retry(problem.orEmpty()) { request++ }
                issues == null -> LinearProgressIndicator()
                issues.isNullOrEmpty() -> Text("No open problems")
                else -> SectionTitle("Open problems")
            }
        }
        items(issues.orEmpty()) { issue ->
            var expanded by rememberSaveable { mutableStateOf(false) }
            ListItem(headlineContent = { Text(issue.title) },
                trailingContent = { Icon(if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown, null) },
                modifier = Modifier.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                    .clickable { expanded = !expanded })
            if (expanded) Column(Modifier.padding(horizontal = 16.dp)) {
                issue.description?.let { Text(it) }
                issue.workaround?.let { Text("Workaround", style = MaterialTheme.typography.titleMedium); Text(it) }
                Note(issue.reports.toString() + if (issue.reports == 1) " report" else " reports")
            }
            HorizontalDivider()
        }
        if (more > 0) item { Note(more.toString() + " more in the dashboard") }
    }
}
