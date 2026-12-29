package dev.fleetfrog.app

import android.net.Uri
import android.content.Intent
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.ui.Alignment
import kotlinx.coroutines.launch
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
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.TextAutoSize
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.CancellationException
import java.text.NumberFormat
import java.time.Instant

@Composable
fun Workspace(model: FleetModel, hub: Hub, open: (Uri) -> Unit) {
    var readingSession by remember { mutableStateOf(false) }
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
                        icon = { Icon(painterResource(destinations[index]), null) }, label = { Text(item.label, maxLines = 1, autoSize = TextAutoSize.StepBased(8.sp, 12.sp)) })
                }
            }
            Column(if (rail) Modifier.weight(1f).navigationBarsPadding() else Modifier.weight(1f)) {
                Box(Modifier.weight(1f)) {
                    tabs.SaveableStateProvider(screen.name) {
                        if (screen == Screen.Fleet) FleetBrowser(model, open)
                        else WorkBrowser(screen, hub, model, widgetRefresh, open) { readingSession = it }
                    }
                }
                if (!rail && !(readingSession && screen == Screen.Sessions)) NavigationBar {
                    Screen.entries.forEachIndexed { index, item ->
                        NavigationBarItem(selected = screen == item, onClick = { screen = item },
                            icon = { Icon(painterResource(destinations[index]), null) }, label = { Text(item.label, maxLines = 1, autoSize = TextAutoSize.StepBased(8.sp, 12.sp)) })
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
private fun WorkBrowser(screen: Screen, hub: Hub, model: FleetModel, widgetRefresh: Int, open: (Uri) -> Unit, readingSession: (Boolean) -> Unit) {
    var cost by rememberSaveable { mutableStateOf(false) }
    var day by rememberSaveable { mutableStateOf<String?>(null) }
    var scrolled by remember { mutableStateOf(false) }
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
            val path = screen.path + when (screen) {
                Screen.Pulls -> "?page=" + page
                Screen.Usage -> "?timeZone=" + Uri.encode(java.time.ZoneId.systemDefault().id)
                else -> ""
            }
            val data = WorkPage(hub.request(path), screen)
            if (screen == Screen.Usage) {
                val totals = data.rows.firstOrNull() as? Totals
                if (totals?.days?.none { it.toString() == day } != false) day = null
                if (totals?.current?.dollars == null) cost = false
                model.saveLimits(hub, data)
            }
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
    LaunchedEffect(screen, lifecycle) {
        while (screen == Screen.Usage && lifecycle == Lifecycle.State.RESUMED) {
            kotlinx.coroutines.delay(60000)
            if (!loading) refresh++
        }
    }
    val data = result
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        val reading = model.conversation?.session?.takeIf {
            screen == Screen.Sessions && (selection == it.id || (wide && selection == null))
        }
        val rows = data?.rows.orEmpty().sortedByDescending { if (it is Agent) it.amount.value(cost) else if (it is Totals) Double.MAX_VALUE else -1.0 }
        val item = rows.firstOrNull { it.id == (selection ?: reading?.id) }
            ?: reading ?: if (wide) data?.rows?.firstOrNull { it !is Totals } else null
        val detail = !wide && item != null
        SideEffect { readingSession(detail && item is Session) }
        fun closeDetail() {
            if (screen == Screen.Sessions) model.conversation = null
            selection = null
        }
        BackHandler(selection != null) { closeDetail() }
        val context = LocalContext.current
        var menu by remember { mutableStateOf(false) }
        Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0), topBar = {
            TopAppBar(title = { Text(if (detail && item is Session) (if (scrolled) item.title else "") else if (detail) heading(item) else screen.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    if (detail) IconButton({ closeDetail() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back to " + screen.title)
                    }
                }, actions = {
                    if (item is Session) {
                        IconButton({
                            val share = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, item.title)
                            context.startActivity(Intent.createChooser(share, null))
                        }) { Icon(Icons.Default.Share, "Share title") }
                    }
                    IconButton({ menu = true }) { Icon(Icons.Default.MoreVert, "More") }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text("Refresh") }, enabled = !loading, onClick = { menu = false; refresh++ })
                    }
                })
        }) { padding ->
            PullToRefreshBox(loading, { refresh++ }, Modifier.padding(padding)) {
            Column(if (detail && item is Session) Modifier.navigationBarsPadding() else Modifier) {
                problem?.let { Retry(it) { refresh++ } }
                if (data == null) return@Column
                Row(Modifier.fillMaxSize()) {
                    if (!detail) LazyColumn(if (wide) Modifier.width(330.dp) else Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
                        if (data.rows.isEmpty()) item {
                            Note(if (data.partial) "No pull requests to show" else "No " + screen.title.lowercase())
                        }
                        itemsIndexed(rows) { index, entry ->
                            val start = entry is Plan && rows.getOrNull(index - 1) !is Plan
                            if (start) SectionTitle("Weekly limits")
                            val top = if (index == 0 || start) 16.dp else 0.dp
                            val bottom = if (index == rows.lastIndex || entry !is Plan && rows.getOrNull(index + 1) is Plan) 16.dp else 0.dp
                            if (entry is Totals) {
                                Text("Last 7 days", Modifier.padding(start = 14.dp, bottom = 6.dp), style = MaterialTheme.typography.titleSmall)
                                Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(top, top, bottom, bottom)) {
                                    Column(Modifier.padding(horizontal = 16.dp)) {
                                        WeeklyChart(entry, null, cost, { cost = it }, day) { day = it }
                                        if (entry.pending > 0) Note("Still counting " + entry.pending + " sessions")
                                    }
                                }
                                return@itemsIndexed
                            }
                            val selected = wide && item == entry
                            val action = { selection = entry.id }
                            val target = if (wide) Modifier.selectable(selected, onClick = action)
                                else Modifier.clickable(onClick = action)
                            if (entry is Agent) {
                                Surface(modifier = Modifier.clip(RoundedCornerShape(top, top, bottom, bottom)).then(target),
                                    color = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainer) {
                                    Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                                        AgentRow(entry, cost, day)
                                    }
                                }
                                return@itemsIndexed
                            }
                            ListItem(headlineContent = { Summary(entry) },
                                leadingContent = when (entry) {
                                    is Plan -> { { AgentMark(entry.tool) } }
                                    is Session -> { { AgentMark(entry.tool) } }
                                    else -> null
                                },
                                colors = ListItemDefaults.colors(containerColor = if (selected)
                                    MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainer),
                                trailingContent = { if (selected) Icon(Icons.Default.Check, null) },
                                modifier = Modifier.clip(RoundedCornerShape(top, top, bottom, bottom)).then(target))
                        }
                        if (page > 0) item { TextButton({ selection = null; page-- }) { Text("Previous page") } }
                        if ((page + 1) * 50 < data.total) item { TextButton({ selection = null; page++ }) { Text("Next page") } }
                    }
                    if (wide) VerticalDivider()
                    if (item != null) key(item.id, if (screen == Screen.Usage) 0 else refreshedDetail) {
                        Column(Modifier.weight(1f).fillMaxHeight().padding(horizontal = 16.dp)) {
                            if (wide) Text(heading(item), Modifier.padding(vertical = 14.dp),
                                style = MaterialTheme.typography.headlineMedium)
                            when (item) {
                                is Session -> ConversationReader(hub, item, model) { scrolled = it }
                                is Agent -> Column(Modifier.verticalScroll(rememberScrollState())) {
                                    WeeklyChart(item.totals, item, cost, { cost = it }, day) { day = it }
                                    Text(if (item.amount.sessions == 1) "1 session" else item.amount.sessions.toString() + " sessions")
                                    Note(NumberFormat.getIntegerInstance().format(item.amount.tokens) + " tokens")
                                }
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
private fun LimitRow(title: String, window: Limit?, tool: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val now by produceState(Instant.now()) {
            while (true) {
                kotlinx.coroutines.delay(60000)
                value = Instant.now()
            }
        }
        val amount = window?.remaining
        if (amount != null && window.reset?.isAfter(now) != false) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                Text((if (amount > 0 && amount < 1) "<1%" else amount.toInt().toString() + "%") + " left",
                    color = if (amount <= 10) sectionColor("amber") else MaterialTheme.colorScheme.onSurface)
            }
            LinearProgressIndicator(progress = { amount.toFloat() / 100 }, color = agentColor(tool),
                trackColor = MaterialTheme.colorScheme.onSurface.copy(alpha = .12f), drawStopIndicator = {},
                modifier = Modifier.fillMaxWidth().height(7.dp))
            window.whenReset(now)?.let { Note(it) }
        } else {
            Text(title, style = MaterialTheme.typography.titleMedium)
            Note(if (window == null) "See limits" else "Waiting for a new reading")
        }
    }
}

private fun relative(time: Instant) = DateUtils.getRelativeTimeSpanString(
    time.toEpochMilli(), System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()

@Composable
private fun Summary(entry: Entry) {
    Column {
        when (entry) {
            is Plan -> LimitRow(entry.summary, entry.week, entry.tool)
            is Totals, is Agent -> Unit
            is Session -> {
                Text(entry.title, Modifier.padding(top = 5.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
                Note(listOfNotNull(entry.agent, entry.machine, entry.at?.let(::relative)).joinToString(" · "))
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
                entry.windows.forEach { LimitRow(it.label, it, entry.tool) }
                entry.at?.let { Note("Updated " + relative(it)) }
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
private fun ConversationReader(hub: Hub, session: Session, model: FleetModel, onScroll: (Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var latest by remember { mutableStateOf(false) }
    var scrollAfterLoad by remember { mutableStateOf(false) }
    val reading = remember {
        model.conversation?.takeIf { it.session.id == session.id } ?: Reading(session)
    }
    val list = reading.scroll
    val scrolled by remember(list) { derivedStateOf { list.firstVisibleItemIndex > 0 } }
    SideEffect { onScroll(scrolled); model.conversation = reading }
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
            var cursor: Int? = from
            while (cursor != null) {
                val batch = hub.messages(session, cursor)
                messages.addAll(batch.messages)
                cursor = batch.next
                next = cursor
                if (!latest) break
            }
            if (latest) scrollAfterLoad = true
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            problem = failure(error)
        } finally { loading = false; latest = false }
    }
    val rows = remember(messages.size) { passages(messages) }
    LaunchedEffect(scrollAfterLoad) {
        if (scrollAfterLoad) {
            list.scrollToItem(rows.size + 1)
            scrollAfterLoad = false
        }
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), state = list, verticalArrangement = Arrangement.spacedBy(9.dp),
            contentPadding = PaddingValues(vertical = 12.dp)) {
            item {
                Text(session.title, style = MaterialTheme.typography.titleLarge)
                Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    AgentMark(session.tool)
                    Note(session.agent + " · " + session.machine)
                }
            }
            items(rows, key = { it.message?.ordinal ?: it.steps.first().ordinal }) { PassageBody(it) }
            item {
                when {
                    loading -> LinearProgressIndicator()
                    problem != null -> Retry(problem.orEmpty()) { request++ }
                    next != null -> TextButton({ request++ }) { Text("Read more") }
                    messages.isEmpty() -> Note("No messages")
                    else -> Spacer(Modifier.height(1.dp))
                }
            }
        }
        if (loading && latest) CircularProgressIndicator(Modifier.align(Alignment.BottomEnd).padding(12.dp))
        val far by remember {
            derivedStateOf {
                val info = list.layoutInfo
                val last = info.visibleItemsInfo.lastOrNull()
                val average = info.visibleItemsInfo.sumOf { it.size } / info.visibleItemsInfo.size.coerceAtLeast(1)
                last != null && (info.totalItemsCount - 1 - last.index) * average + last.offset + last.size -
                    info.viewportEndOffset > info.viewportSize.height / 2
            }
        }
        if (!loading && messages.isNotEmpty() && (far || next != null) && !list.isScrollInProgress) {
            SmallFloatingActionButton(containerColor = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.align(Alignment.BottomEnd).padding(bottom = 10.dp), onClick = {
                if (next == null) scope.launch { list.animateScrollToItem(rows.size + 1) }
                else { latest = true; request++ }
            }) { Icon(Icons.Default.KeyboardArrowDown, "Jump to latest") }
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
