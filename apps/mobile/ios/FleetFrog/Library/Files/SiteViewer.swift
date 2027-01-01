import Network
import Observation
import WebKit

@MainActor @Observable
final class SiteViewer: NSObject, WKNavigationDelegate, WKUIDelegate {
    @ObservationIgnored let view: WKWebView
    private(set) var canGoBack = false
    private(set) var loading = true
    private(set) var stopped = false
    var problem: SiteProblem?
    @ObservationIgnored private var requested: URL?
    @ObservationIgnored private var reloaded = false
    @ObservationIgnored private let source: SiteFiles
    @ObservationIgnored private var observation: NSKeyValueObservation?

    private static let blockOutside = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^\(SiteAddress.scheme):"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]
    """

    static func open(_ source: SiteFiles, at path: String) async throws -> SiteViewer {
        guard let rules = try await WKContentRuleListStore.default()
            .compileContentRuleList(forIdentifier: "library-site", encodedContentRuleList: blockOutside)
        else { throw LibraryFileError.unavailable }
        let viewer = SiteViewer(source, rules: rules)
        guard let start = source.address.url(for: path) else { throw LibraryFileError.unavailable }
        viewer.view.load(URLRequest(url: start))
        return viewer
    }

    private init(_ source: SiteFiles, rules: WKContentRuleList) {
        self.source = source
        let store = WKWebsiteDataStore.nonPersistent()
        var nowhere = ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: 1))
        nowhere.allowFailover = false
        store.proxyConfigurations = [nowhere]
        let setup = WKWebViewConfiguration()
        setup.websiteDataStore = store
        setup.defaultWebpagePreferences.allowsContentJavaScript = false
        setup.preferences.javaScriptCanOpenWindowsAutomatically = false
        setup.preferences.isFraudulentWebsiteWarningEnabled = false
        setup.mediaTypesRequiringUserActionForPlayback = .all
        setup.allowsAirPlayForMediaPlayback = false
        setup.userContentController.add(rules)
        setup.setURLSchemeHandler(source, forURLScheme: SiteAddress.scheme)
        #if os(iOS)
        setup.dataDetectorTypes = []
        setup.allowsInlineMediaPlayback = true
        #endif
        view = WKWebView(frame: .zero, configuration: setup)
        super.init()
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsLinkPreview = false
        observation = view.observe(\.canGoBack) { [weak self] view, _ in
            MainActor.assumeIsolated { self?.canGoBack = view.canGoBack }
        }
    }

    deinit { Task { @MainActor [source] in source.stopAll() } }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 preferences: WKWebpagePreferences) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
        preferences.allowsContentJavaScript = false
        guard let url = action.request.url, !action.shouldPerformDownload else { return (.cancel, preferences) }
        if action.targetFrame?.isMainFrame == true && source.address.contains(url) { requested = url }
        if action.targetFrame?.isMainFrame == true, let folder = source.folder(at: url) {
            webView.load(URLRequest(url: folder))
            return (.cancel, preferences)
        }
        return (allows(url, inFrame: action.targetFrame?.isMainFrame == false) ? .allow : .cancel, preferences)
    }

    func allows(_ url: URL, inFrame: Bool) -> Bool {
        source.address.contains(url) || inFrame && ["about:blank", "about:srcdoc"].contains(url.absoluteString)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        response.canShowMIMEType ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge)
        async -> (URLSession.AuthChallengeDisposition, URLCredential?) { (.cancelAuthenticationChallenge, nil) }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loading = false }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { loading = false }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        loading = false
        let error = error as NSError
        if error.domain == SiteProblem.errorDomain {
            problem = SiteProblem(errorCode: error.code, message: error.localizedDescription)
        }
    }

    func retry() {
        if let requested { view.load(URLRequest(url: requested)) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if reloaded { stopped = true } else {
            reloaded = true
            webView.reload()
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, source.address.contains(url) { webView.load(URLRequest(url: url)) }
        return nil
    }

    #if os(iOS)
    func webView(_ webView: WKWebView, contextMenuConfigurationFor element: WKContextMenuElementInfo) async
        -> UIContextMenuConfiguration? { nil }
    #endif
}
