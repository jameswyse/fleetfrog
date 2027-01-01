package dev.fleetfrog.app.library

import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.ProxyController
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.ServerSocket
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

private class Listener : AutoCloseable {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val requests = CopyOnWriteArrayList<String>()
    val address = "http://127.0.0.1:${server.localPort}"

    init {
        thread(isDaemon = true) {
            while (!server.isClosed) runCatching {
                server.accept().use {
                    it.soTimeout = 500
                    requests.add(runCatching { it.getInputStream().bufferedReader().readLine() }.getOrNull() ?: "connected")
                }
            }
        }
    }

    override fun close() = server.close()
}

private fun hostilePage(outside: String) = """
    <!doctype html><head><link rel="dns-prefetch" href="$outside"><link rel="preconnect" href="$outside">
    <link rel="prefetch" href="$outside/prefetch"><link rel="stylesheet" href="$outside/a.css"><link rel="stylesheet" href="local.css">
    <link rel="icon" href="$outside/icon.png"><link rel="manifest" href="$outside/app.json">
    <style>@import "$outside/b.css";@font-face{font-family:x;src:url($outside/x.woff)}p{font-family:x;background:url($outside/c.png)}</style>
    <meta http-equiv="refresh" content="1;url=$outside/refresh"><base href="$outside/">
    <script>document.title='script ran'</script></head><body onload="document.title='handler ran'"><p>Made-up hostile site</p>
    <img src="$outside/a.png"><img src="file:///etc/hosts" onerror="document.title='handler ran'">
    <iframe src="$outside/frame"></iframe><object data="$outside/object"></object><embed src="$outside/embed">
    <iframe src="file:///etc/hosts"></iframe><iframe src="content://settings/system"></iframe><iframe src="intent:#Intent;end"></iframe>
    <video autoplay muted src="$outside/a.mp4"></video><video autoplay muted src="tide.m3u8"></video>
    <svg><image href="$outside/d.png"/><use href="$outside/e.svg#x"/></svg></body>
""".trimIndent()

@RunWith(AndroidJUnit4::class)
class HostileSiteTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val folder = instrumentation.targetContext.cacheDir.resolve("hostile-site-test")

    private fun <T : Any> onMain(action: () -> T): T {
        lateinit var result: T
        instrumentation.runOnMainSync { result = action() }
        return result
    }

    private fun useOrdinaryNetwork() {
        val ready = CountDownLatch(1)
        onMain { ProxyController.getInstance().clearProxyOverride(Runnable::run, ready::countDown) }
        assertTrue(ready.await(5, TimeUnit.SECONDS))
    }

    @After fun clear() {
        folder.deleteRecursively()
        useOrdinaryNetwork()
    }

    private fun file(path: String, text: String, type: String) = LibraryFile(JSONObject().put("path", path)
        .put("size", text.toByteArray().size).put("mediaType", type).put("missing", false).put("deleted", false).put("url", "/$path")
        .put("sha256", hex(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))))

    @Test fun missingPagesAreReportedInsteadOfShownEmpty() {
        val source = SiteFiles(ItemFiles(listOf(file("index.html", "Home", "text/html")), folder) { _, place -> place.writeText("Home") })
        for ((path, missing) in listOf("index.html" to false, "walk.html" to true)) {
            val finished = CountDownLatch(1)
            val unavailable = AtomicBoolean()
            val client = SiteClient(source, finished = finished::countDown, unavailable = { unavailable.set(true) })
            val view = onMain { isolatedWebView(instrumentation.targetContext, client).apply { loadUrl(source.address.url(path)) } }
            assertTrue(finished.await(15, TimeUnit.SECONDS))
            assertEquals(path, missing, unavailable.get())
            onMain { view.destroy() }
        }
        source.close()
    }

    @Test fun folderLinksOpenAtTheFolder() {
        val texts = mapOf("index.html" to "Home", "walk/index.html" to "<title>Walk</title>")
        val source = SiteFiles(ItemFiles(texts.map { file(it.key, it.value, "text/html") }, folder) { file, place -> place.writeText(texts.getValue(file.path)) })
        val finished = CountDownLatch(1)
        val client = SiteClient(source, finished = finished::countDown)
        val view = onMain { isolatedWebView(instrumentation.targetContext, client) }
        val link = object : WebResourceRequest {
            override fun getUrl() = Uri.parse(source.address.url("walk"))
            override fun isForMainFrame() = true
            override fun isRedirect() = false
            override fun hasGesture() = true
            override fun getMethod() = "GET"
            override fun getRequestHeaders() = emptyMap<String, String>()
        }
        assertTrue(onMain { client.shouldOverrideUrlLoading(view, link) })
        assertTrue(finished.await(15, TimeUnit.SECONDS))
        onMain {
            assertEquals(source.address.url("walk") + "/", view.url)
            assertEquals("Walk", view.title)
            view.destroy()
        }
        source.close()
    }

    @Test fun hostileSitesCannotReachTheNetwork() {
        useOrdinaryNetwork()
        val control = Listener()
        val ordinary = onMain { WebView(instrumentation.targetContext).apply { loadDataWithBaseURL(control.address, hostilePage(control.address), "text/html", null, null) } }
        Thread.sleep(3000)
        onMain { ordinary.destroy() }
        assertTrue(control.requests.toString(), control.requests.any { "/a.png" in it })

        val outside = Listener()
        val texts = mapOf("index.html" to hostilePage(outside.address), "local.css" to "p{color:green}", "tide.m3u8" to "#EXTM3U\n#EXTINF:4,\n${outside.address}/segment.ts\n")
        val types = mapOf("index.html" to "text/html", "local.css" to "text/css", "tide.m3u8" to "video/mp4")
        val source = SiteFiles(ItemFiles(texts.map { file(it.key, it.value, types.getValue(it.key)) }, folder) { file, place -> place.writeText(texts.getValue(file.path)) })
        val finished = CountDownLatch(1)
        runBlocking { blockWebViewNetwork() }
        val start = source.address.url("index.html")
        val view = onMain { isolatedWebView(instrumentation.targetContext, SiteClient(source, finished = finished::countDown)).apply { loadUrl(start) } }
        assertTrue(finished.await(15, TimeUnit.SECONDS))
        Thread.sleep(4000)
        onMain {
            assertEquals(start, view.url)
            assertFalse(view.title.orEmpty(), view.title.orEmpty().endsWith("ran"))
            with(view.settings) {
                assertFalse(javaScriptEnabled || allowFileAccess || allowContentAccess || domStorageEnabled)
                assertTrue(blockNetworkLoads)
            }
            assertFalse(CookieManager.getInstance().acceptCookie())
            view.destroy()
        }
        assertEquals(emptyList<String>(), outside.requests)
        control.close()
        outside.close()
        source.close()
    }
}
