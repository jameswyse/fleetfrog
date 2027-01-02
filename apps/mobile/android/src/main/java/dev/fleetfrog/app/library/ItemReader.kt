package dev.fleetfrog.app.library

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.widget.Toast
import android.graphics.Bitmap
import android.text.format.Formatter
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.MessageBlock
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.Retry
import dev.fleetfrog.app.failure
import dev.fleetfrog.app.library.comments.CommentsLine
import dev.fleetfrog.app.library.comments.CommentsPage
import dev.fleetfrog.app.library.comments.typingOnShortScreen
import dev.fleetfrog.app.library.organise.LibraryOverflow
import dev.fleetfrog.app.library.organise.LocalOrganiser
import dev.fleetfrog.app.library.versions.VersionsPage
import dev.fleetfrog.app.library.versions.VersionLine
import dev.fleetfrog.app.projectPadding
import dev.fleetfrog.app.sectionColor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

internal const val largestAutomaticDownload = 20_000_000

private suspend fun Context.send(place: File, mediaType: String, action: String) {
    val shared = try {
        if (place.startsWith(cacheDir)) place else withContext(Dispatchers.IO) { LibraryCache.shared(this@send, place) }
    } catch (_: IOException) {
        return Toast.makeText(this, "Couldn't share this file. Check the available storage.", Toast.LENGTH_LONG).show()
    }
    val address = FileProvider.getUriForFile(this, "$packageName.library", shared)
    val intent = Intent(action).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    intent.clipData = ClipData.newRawUri(null, address)
    if (action == Intent.ACTION_SEND) intent.setType(mediaType).putExtra(Intent.EXTRA_STREAM, address)
    else intent.setDataAndType(address, mediaType)
    startActivity(Intent.createChooser(intent, null))
}

@Composable
private fun ReaderAction(icon: String, label: String, tint: Color = LocalContentColor.current, action: () -> Unit) {
    IconButton(action, Modifier.semantics { contentDescription = label }) { ProjectGlyph(icon, tint, 23.dp) }
}

@Composable
private fun SaveAction(saved: SavedFiles, item: LibraryItem, files: ItemFiles) {
    val id = item.entry.id
    val scope = rememberCoroutineScope()
    var removing by remember(id) { mutableStateOf(false) }
    when {
        saved.saving(id) -> Box(Modifier.size(48.dp).semantics { contentDescription = "Saving offline" }, contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
        }
        saved.has(id) -> Box {
            ReaderAction("circle-arrow-down", "Saved offline", sectionColor("green")) { removing = true }
            DropdownMenu(removing, { removing = false }) {
                DropdownMenuItem(text = { Text("Remove offline copy") }, onClick = { removing = false; scope.launch { saved.remove(id) } })
            }
        }
        saved.open && item.files.any { it.available } -> ReaderAction("download", "Save offline") { saved.save(item, files) }
    }
}

@Composable
fun LibraryActions(path: LibraryPath) {
    val open = path.item ?: return
    val item = open.item ?: return
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val step = path.step ?: return
    val saved = LocalSavedFiles.current
    val files = open.files
    if (saved != null && files != null && step.kind == LibraryStepKind.Item) SaveAction(saved, item, files)
    val file = when (step.kind) {
        LibraryStepKind.Item, LibraryStepKind.Version -> item.opening.takeIf { item.pictures.isEmpty() }
        LibraryStepKind.File -> item.files.firstOrNull { it.path == step.target }
        else -> null
    }
    if (path.showsItem && item.files.size > 1) ReaderAction("files", "Files") { path.showContents() }
    val place = file?.takeUnless { it.viewer == Viewer.Website && item.files.size > 1 }?.let(open.downloaded::get)
    if (place != null) ReaderAction("share-2", "Share") { scope.launch { context.send(place, file.mediaType, Intent.ACTION_SEND) } }
    val entry = open.entry
    if (step.kind == LibraryStepKind.Item && entry != null) LibraryOverflow(entry)
}

@Composable
fun ItemReader(hub: Hub, path: LibraryPath, refresh: Int, expired: () -> Unit) {
    val open = path.item ?: return
    val step = path.step ?: return
    val context = LocalContext.current
    var retry by remember(open) { mutableIntStateOf(0) }
    val saved = LocalSavedFiles.current
    val organiser = LocalOrganiser.current?.takeIf { it.shown }
    val applied = organiser?.editor?.applied.orEmpty()
    val earlier = remember(open) { applied.size }
    LaunchedEffect(open, refresh, retry, saved?.has(open.id), saved?.copies?.get(open.id), applied.size) {
        if (applied.drop(earlier).any { it.item == open.id && it.leavesLists }) path.leave(open.id)
        else open.refresh(context, hub, saved, expired)
    }
    val item = open.item
    val files = open.files
    val problem = open.problem
    val older = open.older
    val states = key(open.id) { rememberSaveableStateHolder() }
    if (item == null || files == null) {
        Column {
            if (older != null) VersionLine(older, path::showVersions, path::viewLatest)
            if (problem != null) FileProblem(problem) { retry++ } else LoadingBar(Modifier.fillMaxWidth())
        }
        return
    }
    val reads = path.showsItem || step.kind == LibraryStepKind.File || step.kind == LibraryStepKind.Contents
    states.SaveableStateProvider("$older/${path.depth}/${step.target}") {
        Column(Modifier.fillMaxSize()) {
            val viewLatest: (() -> Unit)? = if (older == null) null else path::viewLatest
            if (path.showsItem && organiser != null) {
                VersionLine((older ?: item.version)?.takeIf { older != null || it > 1 }, path::showVersions, viewLatest, latest = open.newest != null && open.newest == item.version) {
                    CommentsLine(organiser.comments.on(open.id), refresh, path::showComments)
                }
            } else if (older != null && !(step.kind == LibraryStepKind.Comments && typingOnShortScreen())) VersionLine(older, path::showVersions, viewLatest)
            if (reads) problem?.let { Retry(it) { retry++ } }
            if (reads && older == null) saved?.problems?.get(open.id)?.let {
                if (saved.has(open.id)) Retry("Couldn't update the offline copy. $it") { retry++ }
                else Retry("Couldn't save ${item.entry.name} offline. $it") { saved.save(item, files) }
            }
            when (step.kind) {
                LibraryStepKind.Contents -> ContentsList(item, path::open)
                LibraryStepKind.Comments -> if (organiser != null) CommentsPage(organiser.comments.on(open.id), organiser, item.version, refresh)
                LibraryStepKind.Versions -> VersionsPage(open.history, item.version, refresh to item.version, { address ->
                    try {
                        hub.request(address)
                    } catch (error: HubProblem) {
                        if (error.expired) expired()
                        throw error
                    }
                }, changed = { retry++ }) { if (it.number == open.history.latest) path.viewLatest() else path.open(it.number) }
                LibraryStepKind.File -> {
                    val file = item.files.firstOrNull { it.path == step.target }
                    if (file == null) FileMessage("No longer in this item", null) else FileReader(open, file, files) { retry++ }
                }
                else -> {
                    val opening = item.opening
                    when {
                        item.pictures.isNotEmpty() -> Gallery(item.pictures, files, path::open)
                        opening != null -> FileReader(open, opening, files) { retry++ }
                        else -> FileMessage("No files", null)
                    }
                }
            }
        }
    }
}

@Composable
private fun Gallery(pictures: List<LibraryFile>, files: ItemFiles, open: (LibraryFile) -> Unit) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = projectPadding(),
        verticalArrangement = Arrangement.spacedBy(18.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        items(pictures, key = { it.path }) { file ->
            Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().clickable { open(file) }.padding(horizontal = 20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (file.viewer == Viewer.Image) FilePicture(files, file, null)
                Text(file.name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun ContentsList(item: LibraryItem, open: (LibraryFile) -> Unit) {
    val context = LocalContext.current
    LazyColumn(Modifier.fillMaxSize(), contentPadding = projectPadding()) {
        items(item.files, key = { it.path }) { file ->
            val folder = file.path.substringBeforeLast('/', "").replace("/", " / ")
            val size = if (file.missing) "Missing" else Formatter.formatShortFileSize(context, file.size)
            ListItem({ Text(file.name) }, if (file.missing) Modifier else Modifier.clickable { open(file) },
                supportingContent = { Text(listOf(folder, size).filter { it.isNotEmpty() }.joinToString(" · ")) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent))
        }
    }
}

private sealed interface Shown {
    class Markdown(val blocks: List<MessageBlock>) : Shown
    class Text(val text: String) : Shown
    class Picture(val bitmap: Bitmap) : Shown
    class Pdf(val pages: PdfPages) : Shown
    data object Site : Shown
    data object Video : Shown
    data object Other : Shown
}

private fun read(file: LibraryFile, place: File): Shown = when (file.viewer) {
    Viewer.Markdown -> readableText(place.readBytes())?.let { Shown.Markdown(markdownBlocks(it)) }
    Viewer.Text, Viewer.Unknown -> readableText(place.readBytes())?.let(Shown::Text)
    Viewer.Image -> decodePicture(android.graphics.ImageDecoder.createSource(place), 4096)?.let(Shown::Picture)
    Viewer.Pdf -> runCatching { Shown.Pdf(PdfPages(place)) }.getOrNull()
    Viewer.Website, Viewer.Drawing -> Shown.Site
    Viewer.Video -> Shown.Video
    Viewer.Unsupported -> null
} ?: Shown.Other

@Composable
private fun FileReader(open: OpenItem, file: LibraryFile, files: ItemFiles, reread: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val waits = file.size > largestAutomaticDownload || file.viewer == Viewer.Unsupported
    var requested by rememberSaveable(file.sha256) { mutableStateOf(false) }
    var attempt by remember(files, file) { mutableIntStateOf(0) }
    var shown by remember(files, file) { mutableStateOf<Shown?>(null) }
    var problem by remember(files, file) { mutableStateOf<String?>(null) }
    var checked by remember(open, file.path) { mutableStateOf(false) }
    LaunchedEffect(files, file, requested, attempt) {
        if (waits && !requested) return@LaunchedEffect
        problem = null
        try {
            val place = files.open(file.path)
            shown = withContext(Dispatchers.IO) { read(file, place) }
            open.downloaded[file] = place
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            problem = failure(error)
            if ((error as? HubProblem)?.missing == true && !checked) {
                checked = true
                reread()
            }
        }
    }
    val issue = problem
    when (val view = shown) {
        is Shown.Markdown -> MarkdownFile(view.blocks, file, requireNotNull(open.item).files, files)
        is Shown.Text -> TextFile(view.text)
        is Shown.Picture -> ImageFile(view.bitmap, file.name)
        is Shown.Pdf -> PdfFile(view.pages)
        Shown.Site -> WebsiteView(files, file, reread)
        Shown.Video -> open.downloaded[file]?.let { place -> VideoFile(place) { shown = Shown.Other } }
        Shown.Other -> FileMessage(file.name, "FleetFrog can't show this type of file.") {
            val place = open.downloaded[file]
            if (place != null) TextButton({ scope.launch { context.send(place, file.mediaType, Intent.ACTION_VIEW) } }) { Text("Open in another app") }
        }
        null -> when {
            issue != null -> FileProblem(issue) { attempt++ }
            waits && !requested -> FileMessage(file.name,
                if (file.viewer == Viewer.Unsupported) "FleetFrog can't show this type of file." else null) {
                Button({ requested = true }) { Text("Download (" + Formatter.formatShortFileSize(context, file.size) + ")") }
            }
            else -> LoadingBar(Modifier.fillMaxWidth())
        }
    }
}
