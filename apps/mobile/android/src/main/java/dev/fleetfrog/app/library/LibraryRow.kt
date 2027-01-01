package dev.fleetfrog.app.library

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import dev.fleetfrog.app.selectionColor
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.relative
import dev.fleetfrog.app.sectionColor
import kotlinx.coroutines.CancellationException
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer

object LibraryIconSize {
    val phone = DpSize(50.dp, 36.dp)
    val tablet = DpSize(65.dp, 46.dp)
}

private const val largestPreview = 4_000_000

private fun InputStream.copyTo(output: ByteArrayOutputStream, limit: Int) {
    val buffer = ByteArray(1 shl 14)
    while (output.size() <= limit) {
        val count = read(buffer)
        if (count < 0) return
        output.write(buffer, 0, count)
    }
    output.reset()
}

object LibraryPictures {
    private val cache = object : LruCache<String, Bitmap>(32_000_000) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    fun clear() = cache.evictAll()

    suspend fun load(hub: Hub, address: String, longest: Int): Bitmap? {
        val key = hub.signInKey + address
        cache.get(key)?.let { return it }
        return try {
            hub.libraryBytes(address, 20_000) { input ->
                val bytes = ByteArrayOutputStream().also { input.copyTo(it, largestPreview) }.toByteArray()
                listOfNotNull(decodePicture(ImageDecoder.createSource(ByteBuffer.wrap(bytes)), longest))
            }.firstOrNull()?.also { cache.put(key, it) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
    }
}

@Composable
private fun LibraryIcon(hub: Hub, entry: LibraryEntry) {
    val size = if (LocalConfiguration.current.smallestScreenWidthDp < 600) LibraryIconSize.phone else LibraryIconSize.tablet
    val longest = with(LocalDensity.current) { (LibraryIconSize.tablet.width * 1.5f).roundToPx() }
    val picture by produceState<Bitmap?>(null, hub, entry.picture) {
        value = entry.picture?.let { LibraryPictures.load(hub, it, longest) }
    }
    val shape = RoundedCornerShape(8.dp)
    val tint = if (isSystemInDarkTheme()) Color(0xff24302b) else Color(0xffe4eae7)
    Box(Modifier.size(size).clip(shape).background(if (entry.opensAsFolder) Color.Transparent else tint), contentAlignment = Alignment.Center) {
        val shown = picture
        if (shown == null) ProjectGlyph(entry.symbol, sectionColor(if (entry.opensAsFolder) "blue" else null), size.height * 0.56f)
        else Image(shown.asImageBitmap(), null, Modifier.fillMaxSize().border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = .1f), shape),
            contentScale = ContentScale.Crop)
    }
}

@Composable
fun LibraryRow(hub: Hub, entry: LibraryEntry, details: List<String?>, modifier: Modifier = Modifier, title: String? = null,
               selected: Boolean? = null, expanded: Boolean? = null, open: (() -> Unit)?) {
    val highlight = if (selected == null) Modifier else Modifier.padding(4.dp).clip(RoundedCornerShape(14.dp))
        .background(if (selected) selectionColor() else Color.Transparent).semantics { this.selected = selected }
    val state = if (expanded == null) Modifier else Modifier.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
    Row(highlight.fillMaxWidth().then(state).clickable(enabled = open != null) { open?.invoke() }.then(modifier).heightIn(min = 56.dp)
        .padding(horizontal = if (selected == null) 14.dp else 10.dp, vertical = if (selected == null) 9.dp else 5.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        if (LocalDensity.current.fontScale < 1.6f) LibraryIcon(hub, entry)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title ?: entry.name, Modifier.weight(1f, fill = false), maxLines = 2, overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.titleMedium)
                if (title == null && LocalSavedFiles.current?.has(entry.id) == true) Box(Modifier.semantics { contentDescription = "Saved offline" }) {
                    ProjectGlyph("circle-arrow-down", sectionColor("green"), 15.dp)
                }
                if (entry.pinned && title == null) Box(Modifier.semantics { contentDescription = "Pinned" }) {
                    ProjectGlyph("pin", MaterialTheme.colorScheme.onSurfaceVariant, 14.dp)
                }
            }
            Text(details.filter { !it.isNullOrEmpty() }.joinToString("\u00A0· "), maxLines = 2, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (expanded != null) Icon(if (expanded) Icons.Default.KeyboardArrowDown else Icons.AutoMirrored.Filled.KeyboardArrowRight, null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

val LibraryEntry.age get() = changed?.let(::relative)
