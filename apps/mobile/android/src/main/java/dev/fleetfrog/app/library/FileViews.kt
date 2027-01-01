package dev.fleetfrog.app.library

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color as Paint
import android.graphics.ImageDecoder
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.MessageBlock
import dev.fleetfrog.app.Note
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.RichBlock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.roundToInt

private const val largestPicture = 4096
private const val largestPage = 3500

fun decodePicture(source: ImageDecoder.Source, longest: Int): Bitmap? = runCatching {
    ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val scale = longest.toFloat() / maxOf(info.size.width, info.size.height)
        if (scale < 1) decoder.setTargetSize((info.size.width * scale).roundToInt().coerceAtLeast(1),
            (info.size.height * scale).roundToInt().coerceAtLeast(1))
    }
}.getOrNull()

suspend fun readPicture(place: File) = withContext(Dispatchers.IO) { decodePicture(ImageDecoder.createSource(place), largestPicture) }

@Composable
fun FileProblem(problem: String, retry: () -> Unit) {
    FileMessage("Couldn't open this file", problem) { TextButton(retry) { Text("Try again") } }
}

@Composable
fun FileMessage(title: String, detail: String?, action: @Composable () -> Unit = {}) {
    Column(Modifier.fillMaxSize().padding(32.dp), Arrangement.spacedBy(8.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        ProjectGlyph("file", MaterialTheme.colorScheme.onSurfaceVariant)
        Text(title, style = MaterialTheme.typography.titleMedium)
        detail?.let { Note(it) }
        action()
    }
}

@Composable
fun TextFile(text: String) {
    val lines = remember(text) { text.lineSequence().flatMap { it.chunkedSequence(4000).ifEmpty { sequenceOf("") } }.toList() }
    SelectionContainer(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainer)) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = readingPadding(12.dp)) {
            items(lines) { Text(it, style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace) }
        }
    }
}

@Composable
private fun readingPadding(side: androidx.compose.ui.unit.Dp) = PaddingValues(start = side, end = side, top = 16.dp,
    bottom = 24.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())

@Composable
fun MarkdownFile(blocks: List<MessageBlock>, document: LibraryFile, listed: List<LibraryFile>, files: ItemFiles) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainer), contentAlignment = Alignment.TopCenter) {
        LazyColumn(Modifier.widthIn(max = 720.dp).fillMaxSize(), contentPadding = readingPadding(20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            items(blocks) { block ->
                val (pictures, text) = block.spans.partition { it.style == "image" }
                if (pictures.isEmpty()) return@items RichBlock(block)
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    pictures.forEach { picture ->
                        val file = picture.href?.let { linkedFile(it, document.path, listed) }?.takeIf { it.viewer == Viewer.Image && it.size <= largestAutomaticDownload }
                        if (file != null) FilePicture(files, file, picture.text)
                        else if (picture.text.isNotEmpty()) PictureLabel(picture.text)
                    }
                    if (text.any { it.text.isNotBlank() }) RichBlock(block.copy(spans = text))
                }
            }
        }
    }
}

@Composable
private fun PictureLabel(label: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        ProjectGlyph("image", MaterialTheme.colorScheme.onSurfaceVariant)
        Note(label)
    }
}

@Composable
fun FilePicture(files: ItemFiles, file: LibraryFile, label: String?) {
    var picture by remember(files, file) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(files, file) { mutableStateOf(false) }
    LaunchedEffect(files, file) {
        try {
            picture = readPicture(files.open(file.path))
            failed = picture == null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failed = true
        }
    }
    val shown = picture
    when {
        shown != null -> Image(shown.asImageBitmap(), label, Modifier.fillMaxWidth().heightIn(max = 2000.dp).clip(RoundedCornerShape(10.dp)),
            alignment = Alignment.CenterStart)
        failed -> PictureLabel(label.orEmpty())
        else -> Box(Modifier.fillMaxWidth().height(120.dp)) { LoadingBar(Modifier.fillMaxWidth()) }
    }
}

@Composable
fun ImageFile(picture: Bitmap, label: String) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds()) {
        val width = constraints.maxWidth.toFloat()
        val height = constraints.maxHeight.toFloat()
        fun move(point: Offset, pan: Offset, zoom: Float) {
            val next = (scale * zoom).coerceIn(1f, 8f)
            val centre = Offset(width / 2, height / 2)
            val moved = (offset + centre - point) * (next / scale) + point - centre + pan
            val fit = minOf(width / picture.width, height / picture.height)
            val spareX = ((picture.width * fit * next - width) / 2).coerceAtLeast(0f)
            val spareY = ((picture.height * fit * next - height) / 2).coerceAtLeast(0f)
            scale = next
            offset = Offset(moved.x.coerceIn(-spareX, spareX), moved.y.coerceIn(-spareY, spareY))
        }
        Image(picture.asImageBitmap(), label, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize()
            .pointerInput(picture, width, height) { detectTransformGestures { point, pan, zoom, _ -> move(point, pan, zoom) } }
            .pointerInput(picture, width, height) {
                detectTapGestures(onDoubleTap = { move(it, Offset.Zero, if (scale > 1f) 1f / scale else 3f) })
            }
            .graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y })
    }
}

class PdfPages(place: File) {
    private val renderer = ParcelFileDescriptor.open(place, ParcelFileDescriptor.MODE_READ_ONLY).let { descriptor ->
        try { PdfRenderer(descriptor) } catch (error: Exception) { descriptor.close(); throw error }
    }
    private var closed = false
    val ratios = try {
        List(renderer.pageCount) { index ->
            renderer.openPage(index).use { it.height.toFloat() / it.width }.also { require(it in 0.05f..20f) }
        }
    } catch (error: Exception) {
        renderer.close()
        throw error
    }

    class Page(val picture: Bitmap, val text: String?)

    @Synchronized fun page(index: Int, width: Int): Page? = if (closed) null else runCatching { draw(index, width) }.getOrNull()

    private fun draw(index: Int, width: Int): Page {
        return renderer.openPage(index).use { page ->
            val scale = minOf(1f, largestPage / (width * maxOf(1f, ratios[index])))
            val picture = Bitmap.createBitmap((width * scale).roundToInt().coerceAtLeast(1),
                (width * ratios[index] * scale).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
            picture.eraseColor(Paint.WHITE)
            page.render(picture, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            val text = if (Build.VERSION.SDK_INT >= 35) page.textContents.joinToString("\n") { it.text }.trim().ifEmpty { null } else null
            Page(picture, text)
        }
    }

    @Synchronized fun close() {
        if (!closed) renderer.close()
        closed = true
    }
}

@Composable
fun PdfFile(pages: PdfPages) {
    DisposableEffect(pages) { onDispose { Dispatchers.IO.dispatch(kotlin.coroutines.EmptyCoroutineContext) { pages.close() } } }
    val list = rememberLazyListState()
    var scale by rememberSaveable { mutableFloatStateOf(1f) }
    var left by rememberSaveable { mutableFloatStateOf(0f) }
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds()) {
        val width = constraints.maxWidth
        fun side(target: Float) = target.coerceIn(0f, width * (scale - 1))
        fun zoom(point: Offset, by: Float) {
            val next = (scale * by).coerceIn(1f, (8_000f / width).coerceIn(1f, 5f))
            val change = next / scale
            val top = (list.firstVisibleItemScrollOffset + point.y) * change - point.y
            scale = next
            left = side((left + point.x) * change - point.x)
            list.requestScrollToItem(list.firstVisibleItemIndex, top.roundToInt())
        }
        LazyColumn(Modifier.fillMaxSize()
            .pointerInput(pages, width) {
                awaitEachGesture {
                    do {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        if (event.changes.count { it.pressed } > 1) {
                            zoom(event.calculateCentroid(useCurrent = true), event.calculateZoom())
                            event.changes.forEach { it.consume() }
                        }
                    } while (event.changes.any { it.pressed })
                }
            }
            .pointerInput(pages, width) { detectTapGestures(onDoubleTap = { zoom(it, if (scale > 1f) 1f / scale else 2.5f) }) }
            .draggable(rememberDraggableState { left = side(left - it) }, Orientation.Horizontal, enabled = scale > 1f),
            state = list, verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())) {
            items(pages.ratios.size) { index ->
                val page by produceState<PdfPages.Page?>(null, pages, index, width, scale) {
                    if (value != null) delay(200)
                    value = withContext(Dispatchers.IO) { pages.page(index, (width * scale).roundToInt()) } ?: value
                }
                val wide = with(LocalDensity.current) { (width * scale).toDp() }
                val name = "Page ${index + 1} of ${pages.ratios.size}"
                Box(Modifier.fillMaxWidth().height(wide * pages.ratios[index]).wrapContentWidth(Alignment.Start, unbounded = true)) {
                    Box(Modifier.requiredWidth(wide).fillMaxHeight().graphicsLayer { translationX = -left }.background(Color.White).semantics {
                        role = Role.Image
                        contentDescription = listOfNotNull(name, page?.text).joinToString("\n")
                    }) {
                        page?.let { Image(it.picture.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds) }
                    }
                }
            }
        }
    }
}

private class VideoPlace(var start: Int) {
    var view: VideoView? = null

    fun keep(): Int {
        view?.currentPosition?.takeIf { it > 0 }?.let { start = it }
        return start
    }
}

@Composable
fun VideoFile(place: File, unplayable: () -> Unit) {
    val saved = rememberSaveable(place.path, saver = Saver({ it.keep() }, ::VideoPlace)) { VideoPlace(0) }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { saved.keep() }
    Box(Modifier.fillMaxSize().background(Color.Black).navigationBarsPadding(), contentAlignment = Alignment.Center) {
        AndroidView(factory = { context: Context ->
            VideoView(context).apply {
                setMediaController(MediaController(context).also { it.setAnchorView(this) })
                setOnErrorListener { _, _, _ -> unplayable(); true }
                setVideoPath(place.path)
                setOnPreparedListener { seekTo(saved.start.coerceAtLeast(1)) }
                saved.view = this
            }
        }, onRelease = { it.stopPlayback() })
    }
}
