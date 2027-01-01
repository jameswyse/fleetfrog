package dev.fleetfrog.app

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal object Dashboard {
    val agents by lazy { read("agent-names") }
    val icons by lazy { read("project-icons") }

    private fun read(name: String): JSONObject {
        val stream = Dashboard::class.java.getResourceAsStream("/$name.json") ?: return JSONObject()
        return stream.bufferedReader().use { JSONObject(it.readText()) }
    }
}

@Composable
fun ProjectGlyph(icon: String?, tint: Color, width: Dp = 25.dp) {
    val name = icon ?: "box"
    val picture = name.length <= 32768 && name.startsWith("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABA")
    val bitmap = remember(name) {
        val encoded = if (picture) name.substringAfter(',') else Dashboard.icons.text(name)
        encoded?.let {
            val bytes = runCatching { Base64.decode(it, Base64.DEFAULT) }.getOrNull() ?: return@let null
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        }
    }
    val size = Modifier.size(width)
    when {
        bitmap == null -> Icon(painterResource(R.drawable.mark_folder), null, size, tint)
        picture -> Image(bitmap, null, size.clip(RoundedCornerShape(20)))
        else -> Icon(bitmap, null, size, tint)
    }
}
