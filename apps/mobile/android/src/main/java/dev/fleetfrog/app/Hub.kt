package dev.fleetfrog.app

import android.content.Context
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import dev.fleetfrog.app.library.LibraryFile
import dev.fleetfrog.app.library.LibraryItem
import dev.fleetfrog.app.library.copyUpTo
import dev.fleetfrog.app.library.hex
import dev.fleetfrog.app.library.libraryItemUnavailable
import dev.fleetfrog.app.library.libraryRefusal
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.SocketTimeoutException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class HubProblem(
    message: String,
    val expired: Boolean = false,
    val missing: Boolean = false,
    val cursorRefused: Boolean = false,
    val itemUnavailable: Boolean = false,
    val disconnected: Boolean = false,
    val status: Int = 0,
    val refusal: JSONObject? = null,
) : IOException(message)

private const val mobileApi = "/mobile/v1"
private const val largestPicture = 4_000_000
private val fileRoutes = listOf("/library/items/", "/library/icons/", "/machine-icons/").map { mobileApi + it }

class Hub(val origin: String, private val token: String) {
    @Volatile var renewed: (Instant) -> Unit = {}
    @Volatile var ended: (disconnected: Boolean) -> Unit = {}
    var online by mutableStateOf(true)
        private set

    fun saved() = JSONObject().put("origin", origin).put("token", token)

    private fun connection(path: String) = (URL(origin + mobileApi + path).openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        useCaches = false
        connectTimeout = 15000
        readTimeout = 20000
        if (token.isNotEmpty()) setRequestProperty("Authorization", "Bearer $token")
    }

    suspend fun features(): List<String> {
        val names = Hub(origin, "").request("").optJSONArray("features") ?: return emptyList()
        return List(names.length()) { names.getString(it) }
    }

    fun liveReadings() = connection("/live").batches().catch { error ->
        if (error is HubProblem && error.expired) ended(error.disconnected)
        throw error
    }

    suspend fun request(path: String, body: JSONObject? = null): JSONObject = try {
        exchange(path, body).also { online = true }
    } catch (error: IOException) {
        online = error is HubProblem
        throw error
    }

    private suspend fun exchange(path: String, body: JSONObject?): JSONObject {
        val connection = connection(path)
        return connection.exchange {
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            when (connection.responseCode) {
                200 -> connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }.also { connection.reportRenewal() }
                204 -> JSONObject()
                else -> throw connection.refusal(path)
            }
        }
    }

    suspend fun libraryItem(id: String) = LibraryItem(request("/library/items/" + UUID.fromString(id)))

    private suspend fun <T : Any> bytes(address: String, timeout: Long = Long.MAX_VALUE, read: (InputStream) -> T): T {
        if (fileRoutes.none(address::startsWith)) throw HubProblem("Couldn't read the hub's reply.")
        val path = address.removePrefix(mobileApi)
        val connection = connection(path)
        return connection.exchange(timeout) {
            if (connection.responseCode != 200) throw connection.refusal(path)
            connection.reportRenewal()
            connection.inputStream.use(read)
        }
    }

    val signInKey by lazy { hex(MessageDigest.getInstance("SHA-256").digest("$origin\n$token".toByteArray())) }

    suspend fun download(file: LibraryFile, place: File) = bytes(requireNotNull(file.url)) { input ->
        place.outputStream().use { input.copyUpTo(file.size, it) }
        Unit
    }

    suspend fun picture(address: String): ByteArray = bytes(address, 20_000) { input ->
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(1 shl 14)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            output.write(buffer, 0, count)
            if (output.size() > largestPicture) throw IOException()
        }
        output.toByteArray()
    }

    private fun HttpURLConnection.reportRenewal() { instant(getHeaderField("FleetFrog-Expires-At"))?.let { runCatching { renewed(it) } } }

    private fun HttpURLConnection.refusal(path: String): HubProblem {
        val library = path.substringBefore('?').split('/').contains("library")
        val answer = if (library && responseCode in 402..499) errorStream?.bufferedReader()?.use { it.readText() } else null
        return when (responseCode) {
            401 -> signInEnded().also { ended(it.disconnected) }
            404 -> HubProblem(if (libraryRefusal(answer)?.getString("reason") == "LibraryVersionUnavailable") "This version is no longer available."
                else if (library || path.startsWith("/sessions/") || path.startsWith("/projects/"))
                "This item is no longer available." else "Check the hub address or update the hub for mobile access.", missing = true,
                itemUnavailable = path.startsWith("/library/items/") && libraryItemUnavailable(answer),
                status = 404, refusal = libraryRefusal(answer))
            else -> HubProblem("Check the hub address and try again.", cursorRefused = responseCode == 400 && library,
                status = responseCode, refusal = libraryRefusal(answer))
        }
    }
}

internal fun HttpURLConnection.signInEnded() =
    HubProblem("Your sign-in has ended.", expired = true, disconnected = getHeaderField("FleetFrog-Sign-In") == "disconnected", status = 401)

internal suspend fun <T : Any> HttpURLConnection.exchange(timeout: Long = 20_000, read: () -> T): T =
    withTimeoutOrNull(timeout) {
        suspendCancellableCoroutine<T> { result ->
            val io = Dispatchers.IO.asExecutor()
            result.invokeOnCancellation { io.execute { disconnect() } }
            io.execute {
                try {
                    if (result.isActive) result.resumeWith(runCatching(read))
                } finally {
                    disconnect()
                }
            }
        }
    } ?: throw SocketTimeoutException()

internal fun urlEncoded(text: String) = URLEncoder.encode(text, "UTF-8").replace("+", "%20")

private const val encoding = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

private fun randomValue() = Base64.encodeToString(ByteArray(32).also(SecureRandom()::nextBytes), encoding)

internal val localDemo = if (BuildConfig.DEBUG) "http://10.0.2.2:57420" to "Connect to local demo" else null

internal fun hubOrigin(input: String): String {
    val address = input.trim().let { if ("://" in it) it else "https://$it" }
    if (address == localDemo?.first) return address
    val uri = runCatching { URI(address) }.getOrNull()
    if (uri == null || uri.scheme?.lowercase() != "https" || uri.host.isNullOrEmpty() ||
        uri.userInfo != null || uri.port !in -1..65535 || uri.rawPath !in listOf("", "/") ||
        uri.rawQuery != null || uri.rawFragment != null
    ) throw HubProblem("Enter your hub's HTTPS address without a path.")
    val port = if (uri.port in listOf(-1, 443)) "" else ":" + uri.port
    return "https://" + uri.host.lowercase() + port
}

class SignIn(input: String) {
    private val hub = Hub(hubOrigin(input), "")
    private val verifier = randomValue()
    private val state = randomValue()

    suspend fun start(): Uri {
        if (hub.request("").optInt("version") != 1) {
            throw HubProblem("This hub doesn't offer mobile access. Check the address or update the hub.")
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())
        val challenge = Base64.encodeToString(digest, encoding)
        return Uri.parse(hub.origin + "/mobile/connect?challenge=$challenge&state=$state")
    }

    suspend fun complete(callback: Uri): Hub {
        fun value(name: String) = callback.getQueryParameters(name).singleOrNull()
        if (callback.scheme != "dev.fleetfrog.app" || callback.authority != null ||
            callback.path != "/connected" || value("state") != state || value("iss") != hub.origin ||
            value("code").isNullOrEmpty()
        ) throw HubProblem("Couldn't verify the sign-in. Start again from this device.")
        val model = android.os.Build.MODEL.filterNot { it.isISOControl() }.trim().take(100).ifEmpty { "Android" }
        val body = JSONObject().put("code", value("code")).put("verifier", verifier).put("device", model)
        return Hub(hub.origin, hub.request("/token", body).getString("token"))
    }
}

class HubStorage(context: Context) {
    private val preferences = context.getSharedPreferences("hubs", Context.MODE_PRIVATE)
    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey("hubs", null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("hubs", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build())
            generateKey()
        }
    }

    fun load(): List<Hub> {
        val saved = preferences.getString("accounts", null) ?: return emptyList()
        val bytes = Base64.decode(saved, encoding)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
        val accounts = JSONArray(String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8))
        return List(accounts.length()) {
            val account = accounts.getJSONObject(it)
            Hub(account.getString("origin"), account.getString("token"))
        }.filter { runCatching { hubOrigin(it.origin) }.getOrNull() == it.origin }
    }

    fun reset() {
        check(preferences.edit().remove("accounts").commit())
    }

    fun save(hubs: List<Hub>) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val data = JSONArray(hubs.map { it.saved() }).toString().toByteArray()
        val encrypted = Base64.encodeToString(cipher.iv + cipher.doFinal(data), encoding)
        if (!preferences.edit().putString("accounts", encrypted).commit()) {
            throw HubProblem("Couldn't save this sign-in. Check the available storage and try again.")
        }
    }
}
