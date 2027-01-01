package dev.fleetfrog.app

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.fleetfrog.app.library.LibraryBrowser
import dev.fleetfrog.app.library.LocalSavedFiles
import dev.fleetfrog.app.library.organise.LibraryOrganiser
import dev.fleetfrog.app.library.organise.LibraryOrganising
import dev.fleetfrog.app.library.organise.LocalOrganiser

@Composable
fun HubMenu(model: FleetModel, refresh: () -> Unit) {
    var showing by remember { mutableStateOf(false) }
    Box {
        IconButton({ showing = true }) {
            Image(painterResource(R.drawable.frog_wink), "Hubs and account", Modifier.size(36.dp))
        }
        DropdownMenu(showing, { showing = false }) {
            model.hubs.forEach { hub ->
                val current = hub === model.hubs.first()
                DropdownMenuItem(text = { Text(hub.origin) },
                    leadingIcon = if (current) { { Icon(Icons.Default.Check, "Current hub") } } else null,
                    onClick = { showing = false; if (!current) model.switch(hub) })
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text("Refresh") }, onClick = { showing = false; refresh() })
            DropdownMenuItem(text = { Text("Add hub") }, onClick = { showing = false; model.addHub(true) })
            DropdownMenuItem(text = { Text("Sign out") }, onClick = { showing = false; model.signOut() })
        }
    }
}

@Composable
private fun TabIcon(screen: Screen, selected: Boolean) {
    val resource = when (screen) {
        Screen.Fleet -> if (selected) R.drawable.fleet_selected else R.drawable.fleet
        Screen.Usage -> if (selected) R.drawable.usage_selected else R.drawable.usage
        Screen.Library -> if (selected) R.drawable.library_selected else R.drawable.library
        Screen.Projects -> if (selected) R.drawable.projects_selected else R.drawable.projects
        Screen.Pulls -> if (selected) R.drawable.pulls_selected else R.drawable.pulls
    }
    Icon(painterResource(resource), null)
}

@Composable
private fun TabLabel(screen: Screen, selected: Boolean) {
    Text(screen.label, autoSize = TextAutoSize.StepBased(minFontSize = 8.sp, maxFontSize = LocalTextStyle.current.fontSize),
        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, maxLines = 1)
}

private val barHeight = 80.dp

@Composable
fun Workspace(model: FleetModel, hub: Hub, open: (Uri) -> Unit) {
    val destinations = Screen.tabs(model.hasLibrary)
    val screen = model.screen.takeIf { it in destinations } ?: Screen.Fleet
    var readingSession by remember(screen) { mutableStateOf(false) }
    var widgetRefresh by rememberSaveable { mutableIntStateOf(0) }
    LaunchedEffect(model.usageRequest) {
        if (model.usageRequest > 0) {
            model.navigate(Screen.Usage)
            widgetRefresh++
            model.consumedUsage()
        }
    }
    if (model.expired) {
        Box(Modifier.windowInsetsPadding(WindowInsets.navigationBars.only(WindowInsetsSides.Horizontal))) { FleetBrowser(model, open) }
        return
    }
    val tabs = rememberSaveableStateHolder()
    val green = sectionColor("green")
    val surface = MaterialTheme.colorScheme.surfaceContainer
    BackHandler(screen != Screen.Fleet) { model.navigate(Screen.Fleet) }
    val editor = model.editor
    val comments = model.comments
    val organiser = remember(hub, editor, comments) {
        if (editor == null || comments == null) null else LibraryOrganiser(editor, comments, hub) { model.connect(hub.origin, open, editor::tell) }
    }
    CompositionLocalProvider(LocalSavedFiles provides model.saved, LocalOrganiser provides organiser) { BoxWithConstraints(Modifier.fillMaxSize()) {
        val rail = maxWidth >= 840.dp
        Row {
            if (rail) NavigationRail(containerColor = surface) {
                destinations.forEach { item ->
                    NavigationRailItem(selected = screen == item, onClick = { model.navigate(item) },
                        colors = NavigationRailItemDefaults.colors(selectedIconColor = green,
                            selectedTextColor = green, indicatorColor = Color.Transparent),
                        icon = { TabIcon(item, screen == item) }, label = { TabLabel(item, screen == item) })
                }
            }
            Column(Modifier.weight(1f)) {
                val bar = !rail && !readingSession
                Box(Modifier.weight(1f).windowInsetsPadding(WindowInsets.navigationBars.only(if (rail) WindowInsetsSides.End else WindowInsetsSides.Horizontal))
                    .then(if (rail) Modifier.consumeWindowInsets(WindowInsets.safeDrawing.only(WindowInsetsSides.Start)) else Modifier).then(if (bar) Modifier.consumeWindowInsets(WindowInsets.navigationBars.only(WindowInsetsSides.Bottom).add(WindowInsets(bottom = barHeight))) else Modifier)) {
                    tabs.SaveableStateProvider(screen.name) {
                        if (screen == Screen.Fleet) FleetBrowser(model, open)
                        else if (screen == Screen.Library) LibraryBrowser(hub, model, open) { readingSession = it }
                        else WorkBrowser(screen, hub, model, widgetRefresh, open) { readingSession = it }
                    }
                    organiser?.let { LibraryOrganising(it, Modifier.align(Alignment.BottomCenter), barBelow = bar) }
                }
                if (bar) NavigationBar(containerColor = surface) {
                    destinations.forEach { item ->
                        NavigationBarItem(selected = screen == item, onClick = { model.navigate(item) },
                            colors = NavigationBarItemDefaults.colors(selectedIconColor = green,
                                selectedTextColor = green, indicatorColor = Color.Transparent),
                            icon = { TabIcon(item, screen == item) }, label = { TabLabel(item, screen == item) })
                    }
                }
            }
        }
    } }
}
