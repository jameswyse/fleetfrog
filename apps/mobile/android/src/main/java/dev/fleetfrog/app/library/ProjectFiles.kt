package dev.fleetfrog.app.library

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.Note
import dev.fleetfrog.app.Retry
import dev.fleetfrog.app.library.organise.LocalOrganiser
import dev.fleetfrog.app.projectPadding
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

@Composable
fun LibraryCard(index: Int, count: Int, color: Color = MaterialTheme.colorScheme.surfaceContainer, content: @Composable () -> Unit) {
    val top = if (index == 0) 18.dp else 0.dp
    val bottom = if (index == count - 1) 18.dp else 0.dp
    Surface(Modifier.fillMaxWidth(), color = color, shape = RoundedCornerShape(top, top, bottom, bottom), content = content)
}

fun LazyListScope.libraryRows(hub: Hub, rows: List<LibraryEntry>, details: (LibraryEntry) -> List<String?>, open: (LibraryEntry) -> Unit) {
    itemsIndexed(rows, key = { _, entry -> entry.id }) { index, entry ->
        LibraryCard(index, rows.size) { LibraryRow(hub, entry, details(entry)) { open(entry) } }
    }
}

fun LazyListScope.pagerRows(hub: Hub, pager: LibraryPager, empty: String, scope: CoroutineScope, details: (LibraryEntry) -> List<String?>,
                            open: (LibraryEntry) -> Unit) {
    val rows = pager.rows
    if (rows != null) {
        if (rows.isEmpty() && pager.problem == null) item { Note(empty) }
        libraryRows(hub, rows, details, open)
    }
    val problem = pager.problem
    val next = pager.next
    when {
        problem != null -> item {
            Retry(problem) { scope.launch { pager.retry() } }
        }
        rows == null -> item { LoadingBar(Modifier.fillMaxWidth()) }
        next != null -> item(key = next) {
            LaunchedEffect(rows) { pager.more() }
            LoadingBar(Modifier.fillMaxWidth().padding(16.dp))
        }
    }
}

fun projectFileDetails(entry: LibraryEntry) = listOf(entry.kindName, entry.age)

@Composable
fun ProjectFiles(hub: Hub, project: String, path: LibraryPath, refresh: Int, expired: () -> Unit) {
    val pager = path.pager(project) { cursor ->
        try {
            LibraryPage(hub.request("$project/library/recent" + LibraryPage.query(cursor)))
        } catch (error: HubProblem) {
            if (error.expired) expired()
            throw error
        }
    }
    val scope = rememberCoroutineScope()
    val applied = LocalOrganiser.current?.editor?.applied.orEmpty()
    LaunchedEffect(pager, refresh) { pager.refresh(refresh) }
    LaunchedEffect(pager, applied.size) { pager.follow(applied) }
    LazyColumn(Modifier.fillMaxSize(), pager.scroll, contentPadding = projectPadding()) {
        pagerRows(hub, pager, "No files", scope, ::projectFileDetails, path::open)
    }
}
