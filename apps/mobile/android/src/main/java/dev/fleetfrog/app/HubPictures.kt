package dev.fleetfrog.app

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import dev.fleetfrog.app.library.decodePicture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.ByteBuffer

private const val longestSide = 320

object HubPictures {
    private val cache = object : LruCache<String, Bitmap>(32_000_000) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    fun clear() = cache.evictAll()

    fun cached(hub: Hub, address: String): Bitmap? = cache.get(hub.signInKey + address)

    suspend fun load(hub: Hub, address: String, saved: File?): Bitmap? = cached(hub, address) ?: try {
        withContext(Dispatchers.IO) {
            val bytes = saved?.takeIf(File::isFile)?.readBytes() ?: hub.picture(address)
            decodePicture(ImageDecoder.createSource(ByteBuffer.wrap(bytes)), longestSide)
        }?.also { cache.put(hub.signInKey + address, it) }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}

class HubPicture(val bitmap: Bitmap?, val loading: Boolean)

@Composable
fun hubPicture(hub: Hub, address: String?, reading: Any, saved: File? = null): HubPicture {
    var picture by remember(hub, address) {
        val cached = address?.let { HubPictures.cached(hub, it) }
        mutableStateOf(HubPicture(cached, address != null && cached == null))
    }
    LaunchedEffect(hub, address, reading) {
        if (address != null && picture.bitmap == null) picture = HubPicture(HubPictures.load(hub, address, saved), false)
    }
    return picture
}
