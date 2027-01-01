package dev.fleetfrog.app

import android.net.Uri
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import android.text.format.DateUtils
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.NumberFormat
import java.time.Instant

val LocalLanding = staticCompositionLocalOf<Modifier> { Modifier }

@Composable
fun FleetApp(model: FleetModel, open: (Uri) -> Unit) {
    Surface(Modifier.fillMaxSize()) {
        val hub = model.hubs.firstOrNull()
        if (model.interrupted) {
            AlertDialog(onDismissRequest = model::dismissInterruption,
                title = { Text("Sign-in interrupted") },
                text = { Text("Start sign-in again from this device.") },
                confirmButton = { TextButton(model::dismissInterruption) { Text("Close") } })
        }
        if (model.removeLocally && hub != null) {
            AlertDialog(onDismissRequest = { model.resolveRemoval(false) },
                title = { Text("Couldn't sign out") },
                text = { Text("The session on " + hub.origin + " will stay active until it expires.") },
                confirmButton = { TextButton({ model.resolveRemoval(true) }) { Text("Remove from this device") } },
                dismissButton = { TextButton({ model.resolveRemoval(false) }) { Text("Cancel") } })
        }
        if (!model.ready) {
            Column(Modifier.safeDrawingPadding().padding(24.dp)) {
                if (model.busy) CircularProgressIndicator() else {
                    var confirm by remember { mutableStateOf(false) }
                    Text("Can't open saved hubs.")
                    TextButton(model::load) { Text("Try again") }
                    TextButton({ confirm = true }) { Text("Forget saved hubs") }
                    if (confirm) AlertDialog(onDismissRequest = { confirm = false },
                        title = { Text("Forget saved hubs?") },
                        text = { Text("You'll need to sign in again. Sessions on your hubs will stay active until they expire.") },
                        confirmButton = { TextButton(model::resetStorage) { Text("Forget hubs") } },
                        dismissButton = { TextButton({ confirm = false }) { Text("Cancel") } })

                }
            }
        } else {
            SharedTransitionLayout {
                if (hub == null || model.adding || isTransitionActive) WaterBackdrop()
                AnimatedContent(hub != null && !model.adding, transitionSpec = {
                    if (targetState) (fadeIn(tween(200, delayMillis = 225)) + slideInVertically(tween(240, delayMillis = 180)) { it / 48 })
                        .togetherWith(fadeOut(tween(105)))
                    else EnterTransition.None.togetherWith(ExitTransition.None)
                }, label = "Show fleet") { connected ->
                    val landing = Modifier.sharedElement(rememberSharedContentState("pond"), this@AnimatedContent,
                        boundsTransform = { _, _ -> tween(380, delayMillis = 55) })
                    CompositionLocalProvider(LocalLanding provides landing) {
                        if (!connected) Connect(model, open)
                        else if (hub != null) key(hub.signInKey) { Workspace(model, hub, open) }
                    }
                }
            }
        }
    }
}

@Composable
private fun Connect(model: FleetModel, open: (Uri) -> Unit) {
    var address by rememberSaveable { mutableStateOf("") }
    val connecting = model.busy || model.hubs.isNotEmpty() && !model.adding
    BackHandler(model.adding) { if (!connecting) model.addHub(false) }
    WaterBackdrop()
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Pond(Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(horizontal = 4.dp))
        Image(painterResource(if (isSystemInDarkTheme()) R.drawable.wordmark_night else R.drawable.wordmark_day),
            "FleetFrog", Modifier.width(208.dp).padding(top = 8.dp, bottom = 38.dp))
        Column(Modifier.widthIn(max = 460.dp).fillMaxWidth().padding(horizontal = 22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        OutlinedTextField(
            value = address, onValueChange = { address = it },
            label = { Text("Hub address") }, placeholder = { Text("hub.example.com") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            singleLine = true, modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(unfocusedContainerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.74f))
        )
        model.problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Button({ model.connect(address, open) }, Modifier.fillMaxWidth().heightIn(min = 54.dp),
            enabled = !connecting && address.isNotBlank(), colors = ButtonDefaults.buttonColors(
                disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
            if (connecting) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
            else Text("Connect", style = MaterialTheme.typography.titleMedium)
        }
        localDemo?.let { (url, label) ->
            TextButton({ address = url; model.connect(address, open) }, enabled = !connecting) {
                Text(label)
            }
        }
        }
        if (model.adding) TextButton({ model.addHub(false) }, enabled = !model.busy) { Text("Cancel") }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FleetBrowser(model: FleetModel, open: (Uri) -> Unit) {
    var selection by rememberSaveable { mutableStateOf<String?>(null) }
    var cloud by rememberSaveable { mutableStateOf(false) }
    val scroll = rememberLazyListState()
    val sandboxScroll = rememberLazyListState()
    val collapsed = rememberSaveable { mutableStateListOf<String>() }
    var query by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    val fleet = model.fleet
    val updates = fleetUpdates(model)
    val sandboxes = updates.sandboxes
    val showCloud = cloud && (sandboxes != null || updates.sandboxError)
    LaunchedEffect(fleet, sandboxes) {
        if (fleet != null && when (selection) {
                null -> false
                "alerts" -> fleet.alerts.isEmpty()
                "requests" -> fleet.requests.isEmpty()
                else -> fleet.machines.none { it.id == selection } && sandboxes?.find(selection) == null
            }) selection = null
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 720.dp
        val sidebar = columnWidth(maxWidth)
        updates.Subscribe(model, !showCloud && (wide || selection == null))
        BackHandler(searching) { searching = false; query = "" }
        BackHandler(selection != null) { selection = null }
        AnimatedContent(if (wide) null else selection, transitionSpec = {
            (fadeIn(tween(230, delayMillis = 55)) + slideInVertically(tween(300)) { it / 36 })
                .togetherWith(fadeOut(tween(140)))
        }, label = "Fleet navigation") { screen ->
        val destination = if (wide) selection else screen
        val machine = if (showCloud) null else fleet?.machines?.firstOrNull { it.id == destination }
            ?: if (wide && selection == null) fleet?.machines?.firstOrNull() else null
        val sandbox = if (!showCloud) null else sandboxes?.find(destination)
            ?: if (wide && selection == null) sandboxes?.providers?.firstNotNullOfOrNull { it.sandboxes.firstOrNull() } else null
        val detail = !wide && screen != null && fleet != null
        val repos = if (machine != null && updates.projectPages) projectNavigation(machine.id) else null
        val browsing = repos?.nested == true
        BackHandler(browsing) { repos?.back() }
        val heading = if (browsing) repos?.title else when (destination) {
            "alerts" -> "Alerts"
            "requests" -> "Waiting for you"
            else -> null
        }
        val toolbar: @Composable () -> Unit = {
            TopAppBar(
                title = {
                    if (detail) Text(heading ?: "Fleet", maxLines = 1, overflow = TextOverflow.Ellipsis)
                    else if (searching) TextField(query, { query = it }, singleLine = true, placeholder = { Text(if (showCloud) "Find a sandbox" else "Find a machine") })
                    else Text("Fleet", style = MaterialTheme.typography.headlineMedium)
                },
                navigationIcon = {
                    if (detail) IconButton({ if (browsing) repos?.back() else selection = null }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, if (browsing) "Back" else "Back to Fleet")
                    }
                },
                actions = {
                    if (!detail && !searching && !showCloud) {
                        Row(Modifier.heightIn(min = 48.dp).toggleable(model.showStats, role = Role.Switch) { model.toggleStats() },
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("Stats", style = MaterialTheme.typography.labelLarge)
                            Switch(model.showStats, onCheckedChange = null,
                                colors = SwitchDefaults.colors(checkedTrackColor = sectionColor("green")))
                        }
                    }
                    if (!detail) {
                        IconButton({ searching = !searching; query = "" }) {
                            if (searching) Icon(Icons.Default.Close, "Close search") else Icon(Icons.Default.Search, "Search")
                        }
                        if (!searching) HubMenu(model, model::reload)
                    }
                }
            )
        }
        val split = wide && fleet != null
        Scaffold(contentWindowInsets = WindowInsets.statusBars, topBar = {
            if (!split) toolbar()
        }) { padding ->
            Column(Modifier.padding(padding).consumeWindowInsets(padding)) {
                if (model.busy && fleet == null) LoadingBar(Modifier.fillMaxWidth())
                model.problem?.let {
                    Text(it, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
                    if (fleet != null) Text("Last updated " + java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(fleet.loaded)),
                        Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall)
                    if (model.expired) {
                        TextButton({ model.connect(model.hubs.first().origin, open) }) { Text("Sign in again") }
                    } else TextButton(model::reload) { Text("Try again") }
                }
                if (fleet == null) return@Column
                Row(Modifier.fillMaxSize()) {
                    if (!detail) {
                        Column(if (wide) Modifier.width(sidebar) else Modifier.fillMaxWidth()) {
                            if (split) toolbar()
                            if (sandboxes != null || updates.sandboxError) {
                                val labels = listOf("Machines " + fleet.machines.size,
                                    "Sandboxes" + (sandboxes?.count?.takeUnless { updates.sandboxError }?.let { " $it" } ?: ""))
                                val selectedTab = if (showCloud) 1 else 0
                                PrimaryTabRow(selectedTab, contentColor = sectionColor("green"), indicator = {
                                    TabRowDefaults.PrimaryIndicator(Modifier.tabIndicatorOffset(selectedTab, matchContentSize = true),
                                        width = androidx.compose.ui.unit.Dp.Unspecified, color = sectionColor("green"))
                                }) {
                                    labels.forEachIndexed { index, label ->
                                        Tab(selected = cloud == (index == 1), onClick = {
                                            cloud = index == 1
                                            selection = null
                                            query = ""
                                            searching = false
                                        }, text = { Text(label) }, selectedContentColor = sectionColor("green"),
                                            unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                            PullToRefreshBox(model.busy, model::reload, Modifier.fillMaxSize()) {
                                if (showCloud) {
                                    SandboxList(updates, sandboxScroll, query, sandbox?.key, model::reload) { selection = it }
                                } else {
                                    FleetList(model.hubs.first(), fleet, scroll, query, collapsed, updates, model.showStats,
                                        selected = if (wide) machine?.id ?: selection else null,
                                        navigate = { selection = it }, review = { model.review(it, open) })
                                }
                            }
                        }
                    }
                    if (wide) VerticalDivider()
                    if (detail || wide) key(destination, machine?.id, sandbox?.key) {
                        PullToRefreshBox(model.busy, model::reload, Modifier.weight(1f)) {
                            if (browsing && machine != null) {
                                Column(Modifier.fillMaxSize().padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                    if (wide) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                        IconButton({ repos.back() }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                                        Text(heading.orEmpty(), style = MaterialTheme.typography.titleLarge)
                                    }
                                    ProjectBrowser(model.hubs.first(), "/machines/" + Uri.encode(machine.id), repos,
                                        fleet.loaded.toInt(), wide, open, model::reload)
                                }
                            } else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding()
                                .padding(horizontal = if (destination == "alerts") 12.dp else 18.dp).padding(bottom = 20.dp)) {
                                if (wide && heading != null) Text(heading, Modifier.padding(vertical = 14.dp).semantics { heading() },
                                    style = MaterialTheme.typography.headlineSmall)
                                when (destination) {
                                    "requests" -> fleet.requests.forEach { review ->
                                        ListItem(headlineContent = { Text(review.name) },
                                            supportingContent = { Text(review.detail) },
                                            modifier = Modifier.clickable { model.review(review, open) })
                                    }
                                    "alerts" -> Card(Modifier.fillMaxWidth().padding(top = 8.dp),
                                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
                                        fleet.alerts.forEach { alert ->
                                            ListItem(headlineContent = { Text(alert.title) },
                                                supportingContent = { Text(alert.detail) },
                                                colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                                                modifier = if (alert.machineId == null) Modifier else
                                                    Modifier.clickable { selection = alert.machineId })
                                        }
                                    }
                                    else -> if (machine != null) MachineDetails(machine, model.hubs.first(), updates, repos)
                                        else if (sandbox != null) SandboxDetails(sandbox, updates.sandboxError)
                                }
                            }
                        }
                    }
                }
            }
        }
        }
    }
}

@Composable
private fun FleetList(hub: Hub, fleet: Fleet, scroll: LazyListState, query: String, collapsed: MutableList<String>,
                      updates: FleetUpdates, stats: Boolean, selected: String?, navigate: (String) -> Unit,
                      review: (Review) -> Unit) {
    fun row(id: String, action: () -> Unit): Modifier =
        if (selected == null) Modifier.clickable(onClick = action)
        else Modifier.selectable(selected == id, onClick = action)

    val visible = fleet.machines.filter { it.name.contains(query, true) || it.hostname.contains(query, true) }
    val groups = fleet.groups.associateBy { it.id }
    LazyColumn(Modifier.fillMaxSize(), state = scroll, contentPadding = PaddingValues(bottom = 16.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
        if (query.isEmpty()) {
            item { FleetOverview(fleet, stats, updates) }
            if (fleet.requests.isNotEmpty()) item {
                Surface(row("requests") { fleet.requests.singleOrNull()?.let(review) ?: navigate("requests") }
                    .padding(horizontal = 14.dp, vertical = 4.dp).fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp), color = if (isSystemInDarkTheme()) Color(0xFF193553) else Color(0xFFD9EAFF),
                    contentColor = MaterialTheme.colorScheme.primary) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.CheckCircle, null)
                        Text(fleet.requests.size.toString() + " waiting for you", Modifier.weight(1f).padding(start = 12.dp),
                            style = MaterialTheme.typography.titleMedium)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
                    }
                }
            }
            if (fleet.alerts.isNotEmpty()) item {
                Surface(row("alerts") { navigate("alerts") }.padding(horizontal = 14.dp, vertical = 4.dp).fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp), color = if (isSystemInDarkTheme()) Color(0xFF33280F) else Color(0xFFFDF1DC),
                    contentColor = MaterialTheme.colorScheme.tertiary) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Warning, null)
                        Text(fleet.alerts.singleOrNull()?.title ?: (fleet.alerts.size.toString() + " alerts"),
                            Modifier.weight(1f).padding(start = 12.dp), style = MaterialTheme.typography.titleMedium)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null)
                    }
                }
            }
        }
        if (visible.isEmpty()) item { SectionTitle(if (query.isEmpty()) "No machines" else "No matching machines") }
        (fleet.groups.map { it.id } + listOf(null)).forEach { id ->
            val group = id?.let(groups::get)
            val rows = visible.filter { if (id == null) it.groupId !in groups else it.groupId == id }
            if (rows.isEmpty()) return@forEach
            val closed = id != null && id in collapsed && query.isEmpty()
            if (group != null) item {
                TextButton({ if (!collapsed.remove(group.id)) collapsed.add(group.id) },
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp).semantics {
                        heading()
                        stateDescription = if (closed) "Collapsed" else "Expanded"
                    }, enabled = query.isEmpty()) {
                    val tint = projectColor(group)
                    ProjectGlyph(group.icon ?: "folder", tint)
                    Text(group.name, Modifier.weight(1f).padding(start = 8.dp), color = tint,
                        style = MaterialTheme.typography.titleMedium)
                    Icon(if (closed) Icons.AutoMirrored.Filled.KeyboardArrowRight else Icons.Default.KeyboardArrowDown,
                        null, tint = tint)
                }
            } else if (groups.isNotEmpty()) item { SectionTitle("Other") }
            if (!closed) items(rows, key = { it.id }) { machine ->
                MachineCard(hub, machine, if (updates.disconnected) null else updates.readings.current[machine.id],
                    stats, selected == machine.id, row(machine.id) { navigate(machine.id) })
            }
        }
    }
}

@Composable
fun SectionTitle(title: String, inset: androidx.compose.ui.unit.Dp = 14.dp) {
    Text(title, Modifier.padding(start = inset, top = 22.dp, bottom = 8.dp).semantics { heading() },
        color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.titleMedium)
}

fun bytes(n: Double): String {
    val (unit, count) = when {
        n < 1e9 -> "MB" to n / 1e6
        n < 1e12 -> "GB" to n / 1e9
        else -> "TB" to n / 1e12
    }
    return NumberFormat.getNumberInstance().apply { maximumFractionDigits = if (unit == "TB") 1 else 0 }.format(count) + " " + unit
}

fun percent(value: Double) = NumberFormat.getPercentInstance().format(value)

@Composable
private fun Meter(title: String, value: Double, note: String? = null) {
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row {
            Text(title, Modifier.weight(1f))
            Text(percent(value))
        }
        LinearProgressIndicator(progress = { value.toFloat().coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth(),
            color = if (value >= 0.9) MaterialTheme.colorScheme.tertiary else sectionColor("green"), drawStopIndicator = {},
            trackColor = MaterialTheme.colorScheme.surfaceVariant)
        if (note != null) Text(note, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

fun uptime(boot: Instant): String {
    val minutes = java.time.Duration.between(boot, Instant.now()).toMinutes().coerceAtLeast(0)
    val (value, unit) = when {
        minutes >= 1440 -> minutes / 1440 to "day"
        minutes >= 60 -> minutes / 60 to "hour"
        else -> minutes to "minute"
    }
    return "$value $unit" + if (value == 1L) "" else "s"
}

@Composable
private fun MachineDetails(machine: Machine, hub: Hub, updates: FleetUpdates, repos: ProjectNavigation?) {
    var more by rememberSaveable(machine.id) { mutableStateOf(false) }
    Row(Modifier.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        MachineIcon(hub, machine, Modifier.size(76.dp, 68.dp))
        Column {
            Text(machine.name, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall)
            Text(listOfNotNull(machine.processor, machine.memory?.let(::memorySize), machine.os).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (machine.online) {
        Text(machine.bootedAt?.let { "Online · Up " + uptime(it) } ?: "Online",
            style = MaterialTheme.typography.bodySmall, color = sectionColor("green"))
    }
    Performance(hub, machine, updates)
    machine.sampledAt?.takeIf { machine.online && (updates.disconnected || machine.id !in updates.readings.current) }?.let { time ->
        val updated = runCatching { Instant.parse(time).toEpochMilli() }.getOrNull()
        if (updated != null && System.currentTimeMillis() - updated >= 180000) Text("Updated " + DateUtils.getRelativeTimeSpanString(updated),
            Modifier.padding(12.dp), style = MaterialTheme.typography.bodySmall)
    }
    if (machine.disks.isNotEmpty()) {
        SectionTitle("Storage")
        Card(Modifier.fillMaxWidth()) {
            machine.disks.forEach { disk -> disk.share?.let { Meter(disk.name, it, bytes(disk.free) + " free of " + bytes(disk.total)) } }
        }
    }
    if (repos != null) TextButton({ repos.show(ProjectSection.Repos) }) {
        ProjectGlyph("library", MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(8.dp))
        Text("Repos")
    }
    TextButton({ more = !more }) { Text(if (more) "Less" else "More") }
    if (more) {
        Text(machine.hostname)
        Text(machine.os)
        machine.processor?.let { Text(it) }
        Text("Agent " + machine.agent)
    }
}
