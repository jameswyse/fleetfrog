package dev.fleetfrog.app.library

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import dev.fleetfrog.app.selectionColor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import dev.fleetfrog.app.Hub
import dev.fleetfrog.app.ProjectGlyph
import dev.fleetfrog.app.hubPicture
import dev.fleetfrog.app.library.organise.LibraryMenu
import dev.fleetfrog.app.library.organise.LocalOrganiser
import dev.fleetfrog.app.relative
import dev.fleetfrog.app.sectionColor

object LibraryIconSize {
    val phone = DpSize(50.dp, 36.dp)
    val tablet = DpSize(65.dp, 46.dp)
}

@Composable
private fun LibraryIcon(hub: Hub, entry: LibraryEntry) {
    val size = if (LocalConfiguration.current.smallestScreenWidthDp < 600) LibraryIconSize.phone else LibraryIconSize.tablet
    val picture = hubPicture(hub, entry.picture, entry).bitmap
    val icon = hubPicture(hub, entry.iconUrl, entry, LocalSavedFiles.current?.iconPlace(entry))
    val shape = RoundedCornerShape(8.dp)
    val tint = if (isSystemInDarkTheme()) Color(0xff24302b) else Color(0xffe4eae7)
    Box(Modifier.size(size).clip(shape).background(if (entry.opensAsFolder) Color.Transparent else tint), contentAlignment = Alignment.Center) {
        when {
            picture != null -> Image(picture.asImageBitmap(), null, Modifier.fillMaxSize().border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = .1f), shape),
                contentScale = ContentScale.Crop)
            icon.bitmap != null -> Image(icon.bitmap.asImageBitmap(), null, Modifier.size(size.height * .78f).clip(RoundedCornerShape(6.dp)))
            !icon.loading -> ProjectGlyph(entry.symbol, sectionColor(if (entry.opensAsFolder) "blue" else null), size.height * 0.56f)
        }
    }
}

@Composable
fun LibraryRow(hub: Hub, entry: LibraryEntry, details: List<String?>, modifier: Modifier = Modifier, title: String? = null,
               selected: Boolean? = null, expanded: Boolean? = null, open: (() -> Unit)?) {
    val highlight = if (selected == null) Modifier else Modifier.padding(4.dp).clip(RoundedCornerShape(14.dp))
        .background(if (selected) selectionColor() else Color.Transparent).semantics { this.selected = selected }
    val state = if (expanded == null) Modifier else Modifier.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
    val organiser = LocalOrganiser.current?.takeIf { title == null && it.shown }
    key(entry.id) {
        var menu by remember { mutableStateOf(false) }
        val working = organiser?.editor?.working == entry.id && title == null
        Box {
            if (organiser != null) LibraryMenu(organiser, entry, menu, DpOffset(14.dp, 0.dp)) { menu = false }
            Row(highlight.fillMaxWidth().then(state).combinedClickable(enabled = open != null || organiser != null, onLongClickLabel = organiser?.let { "More" },
                onLongClick = organiser?.let { { menu = true } }) { open?.invoke() }.then(modifier).alpha(if (working) .5f else 1f).heightIn(min = 56.dp)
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
    }
}

val LibraryEntry.age get() = changed?.let(::relative)
