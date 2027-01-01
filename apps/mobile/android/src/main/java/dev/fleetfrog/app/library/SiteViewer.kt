package dev.fleetfrog.app.library

import android.content.Context
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import dev.fleetfrog.app.HubProblem
import dev.fleetfrog.app.LoadingBar
import dev.fleetfrog.app.failure
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

internal suspend fun blockWebViewNetwork() {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS)
    ) throw HubProblem("Update Android System WebView, then try again.")
    val nowhere = ProxyConfig.Builder().addProxyRule("socks5://127.0.0.1:1").removeImplicitRules().build()
    suspendCancellableCoroutine { ready ->
        ProxyController.getInstance().setProxyOverride(nowhere, Runnable::run) { if (ready.isActive) ready.resume(Unit) }
    }
    CookieManager.getInstance().setAcceptCookie(false)
}

class SiteClient(
    private val source: SiteFiles,
    private val moved: (WebView, String?) -> Unit = { _, _ -> },
    private val finished: () -> Unit = {},
    private val unavailable: () -> Unit = {},
    private val stopped: () -> Unit = {},
) : WebViewClient() {
    override fun onPageFinished(view: WebView, url: String?) = finished()

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        val range = request.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.value
        val reply = source.reply(request.method, request.url.toString(), range)
        val encoding = if (reply.mediaType.startsWith("text/")) "utf-8" else null
        return WebResourceResponse(reply.mediaType, encoding, reply.status, reply.reason, reply.headers, reply.body)
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url.toString()
        if (!source.address.contains(url)) return true
        val folder = source.folderAddress(url)?.takeIf { request.isForMainFrame } ?: return false
        view.loadUrl(folder)
        return true
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame) unavailable()
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) = moved(view, url)

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        stopped()
        return true
    }
}

fun isolatedWebView(context: Context, client: SiteClient) = WebView(context).apply {
    layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    webViewClient = client
    isHapticFeedbackEnabled = false
    with(settings) {
        javaScriptEnabled = false
        javaScriptCanOpenWindowsAutomatically = false
        allowFileAccess = false
        allowContentAccess = false
        blockNetworkLoads = true
        domStorageEnabled = false
        setGeolocationEnabled(false)
        safeBrowsingEnabled = false
        setSupportMultipleWindows(false)
        mediaPlaybackRequiresUserGesture = true
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        cacheMode = WebSettings.LOAD_NO_CACHE
        useWideViewPort = true
        loadWithOverviewMode = true
        builtInZoomControls = true
        displayZoomControls = false
    }
}

@Composable
fun WebsiteView(files: ItemFiles, file: LibraryFile, reread: () -> Unit) {
    val drawing = file.viewer == Viewer.Drawing
    var page by rememberSaveable { mutableStateOf(if (drawing) "" else file.path) }
    var attempt by remember { mutableIntStateOf(0) }
    val source = remember(files, attempt) { SiteFiles(files, file.path.takeIf { drawing }) }
    var view by remember(source) { mutableStateOf<WebView?>(null) }
    var back by remember(source) { mutableStateOf(false) }
    var loading by remember(source) { mutableStateOf(true) }
    var problem by remember(source) { mutableStateOf<String?>(null) }
    var blocked by remember { mutableStateOf(false) }
    DisposableEffect(source) { onDispose(source::close) }
    LaunchedEffect(source) {
        try {
            blockWebViewNetwork()
            blocked = true
        } catch (error: HubProblem) {
            problem = error.message
        }
    }
    BackHandler(back) { if (problem == null) view?.goBack() else attempt++ }
    val issue = problem
    if (issue != null) return FileProblem(issue) {
        reread()
        attempt++
    }
    if (!blocked) return LoadingBar(Modifier.fillMaxWidth())
    Box(Modifier.fillMaxSize()) {
        key(source) {
            AndroidView(factory = { context ->
                var visited = page
                val client = SiteClient(source,
                    moved = { web, url ->
                        back = web.canGoBack()
                        url?.let(source.address::path)?.let { visited = it }
                    },
                    finished = {
                        loading = false
                        if (problem == null) page = visited
                    },
                    unavailable = { problem = source.failure?.let(::failure) ?: "This page isn't in the saved site." },
                    stopped = { problem = "The website stopped." })
                isolatedWebView(context, client).also {
                    view = it
                    it.loadUrl(source.address.url(page))
                }
            }, modifier = Modifier.fillMaxSize(), onRelease = WebView::destroy)
        }
        if (loading) LoadingBar(Modifier.fillMaxWidth())
    }
}
