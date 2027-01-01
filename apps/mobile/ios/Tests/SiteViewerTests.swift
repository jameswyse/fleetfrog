import Foundation
import os
import Network
import Testing
import WebKit
@testable import MobileNavigation

private final class Listener: @unchecked Sendable {
    private let listener: NWListener
    private let lock = NSLock()
    private var received: [String] = []
    var requests: [String] { lock.withLock { received } }
    var port: UInt16 { listener.port?.rawValue ?? 0 }

    init() async throws {
        listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
        await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
            listener.stateUpdateHandler = { [listener] state in
                if case .ready = state {
                    listener.stateUpdateHandler = nil
                    ready.resume()
                }
            }
            listener.start(queue: .global())
        }
    }

    private func accept(_ connection: NWConnection) {
        let id = lock.withLock {
            received.append("connected")
            return received.count - 1
        }
        connection.start(queue: .global())
        connection.receive(minimumIncompleteLength: 1, maximumLength: 2048) { data, _, _, _ in
            if let line = data.map({ String(decoding: $0, as: UTF8.self) })?.split(separator: "\r\n").first {
                self.lock.withLock { self.received[id] = String(line) }
            }
            connection.cancel()
        }
    }

    deinit { listener.cancel() }
}

private func hostilePage(_ outside: String) -> String {
    """
    <!doctype html><head><link rel="dns-prefetch" href="\(outside)"><link rel="preconnect" href="\(outside)">
    <link rel="prefetch" href="\(outside)/prefetch"><link rel="stylesheet" href="\(outside)/a.css"><link rel="stylesheet" href="local.css">
    <link rel="icon" href="\(outside)/icon.png"><link rel="manifest" href="\(outside)/app.json">
    <style>@import "\(outside)/b.css";@font-face{font-family:x;src:url(\(outside)/x.woff)}p{font-family:x;background:url(\(outside)/c.png)}</style>
    <meta http-equiv="refresh" content="0;url=\(outside)/refresh"><base href="\(outside)/">
    <script>document.title='script ran'</script></head><body onload="document.title='handler ran'"><p>Made-up hostile site</p>
    <img src="\(outside)/a.png"><img src="file:///etc/hosts" onerror="document.title='handler ran'">
    <iframe src="\(outside)/frame"></iframe><object data="\(outside)/object"></object><embed src="\(outside)/embed">
    <video autoplay muted src="\(outside)/a.mp4"></video><video autoplay muted src="\(SiteAddress.scheme)://HOST/tide.m3u8"></video>
    <svg><image href="\(outside)/d.png"/><use href="\(outside)/e.svg#x"/></svg></body>
    """
}

@MainActor private func settle(_ milliseconds: Int) async throws { try await Task.sleep(for: .milliseconds(milliseconds)) }

@MainActor private func wait(until ready: () -> Bool) async throws {
    for _ in 0..<300 where !ready() { try await settle(100) }
}

@MainActor @Test func hostileSitesCannotReachTheNetwork() async throws {
    let control = try await Listener()
    let ordinary = WKWebView()
    ordinary.loadHTMLString(hostilePage("http://127.0.0.1:\(control.port)"), baseURL: nil)

    let listener = try await Listener()
    let outside = "http://127.0.0.1:\(listener.port)"
    let playlist = "#EXTM3U\n#EXTINF:4,\n\(outside)/segment.ts\n"
    let page = hostilePage(outside)
    let texts = ["index.html": page, "tide.m3u8": playlist, "local.css": "p{color:green}"]
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = ItemFiles([listedFile("index.html", page, type: "text/html"), listedFile("local.css", "p{color:green}", type: "text/css"),
                           listedFile("tide.m3u8", playlist, type: "video/mp4")], in: folder) { try received(texts[$0.path] ?? "") }
    let source = SiteFiles(files: files)
    let viewer = try await SiteViewer.open(source, at: "index.html")
    try await wait { !viewer.loading && !control.requests.isEmpty }
    try await settle(1500)
    #expect(!viewer.loading)
    #expect(viewer.view.title == "")
    #expect(viewer.view.url == source.address.url(for: "index.html"))
    #expect(viewer.view.configuration.websiteDataStore.proxyConfigurations.count == 1)
    #expect(viewer.view.configuration.userContentController.userScripts.isEmpty)
    #expect(await viewer.view.configuration.websiteDataStore.httpCookieStore.allCookies().isEmpty)
    for address in [outside, "file:///etc/hosts", "data:text/html,hello", "about:blank", "tel:000", "\(SiteAddress.scheme)://other/index.html"] {
        #expect(!viewer.allows(try #require(URL(string: address)), inFrame: false), "\(address)")
    }
    #expect(viewer.allows(try #require(URL(string: "about:srcdoc")), inFrame: true))
    #expect(!viewer.allows(try #require(URL(string: outside)), inFrame: true))
    #expect(!control.requests.isEmpty)
    #expect(listener.requests == [])
}

@MainActor @Test func sitesServeOnlyTheirListedFiles() async throws {
    let texts = ["index.html": "Home", "walk/index.html": "Walk", "maps/start #1 %.html": "Map", "clip.mp4": "0123456789", "list.mp4": "# tide\n\0#EXTM3U\n"]
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = SiteFiles(files: ItemFiles(texts.map { listedFile($0.key, $0.value, type: $0.key.hasSuffix("mp4") ? "video/mp4" : "text/html") }, in: folder) {
        try received(texts[$0.path] ?? "")
    })
    let root = "\(SiteAddress.scheme)://\(source.address.host)/"

    func status(_ address: String, _ change: (inout URLRequest) -> Void = { _ in }) async throws -> (Int, String, HTTPURLResponse) {
        var request = URLRequest(url: try #require(URL(string: address)))
        change(&request)
        do {
            let reply = try await source.reply(to: request)
            return (reply.response.statusCode, String(decoding: reply.body.subdata(in: reply.range), as: UTF8.self), reply.response)
        } catch let problem as SiteProblem { return (problem.errorCode, "", HTTPURLResponse()) }
    }

    for (path, text) in [("", "Home"), ("index.html?a=1#b", "Home"), ("walk/", "Walk"), ("maps/start%20%231%20%25.html", "Map")] {
        let (code, body, response) = try await status(root + path)
        #expect(code == 200 && body == text)
        #expect(response.value(forHTTPHeaderField: "Content-Security-Policy") == SiteFiles.policy)
    }
    #expect(try await status(root + "walk").1 == "Walk")
    for path in ["../index.html", "walk/../../etc/hosts", "%2e%2e/index.html", "walk%2Findex.html", "walk%5Cindex.html", "secret.txt", "index.html%00", "//index.html", "list.mp4"] {
        #expect(try await status(root + path).0 == 404, "\(path)")
    }
    for address in ["\(SiteAddress.scheme)://other/index.html", "https://\(source.address.host)/index.html", "file:///etc/hosts",
                    "\(SiteAddress.scheme)://kit:frog@\(source.address.host)/index.html"] {
        #expect(try await status(address).0 == 404, "\(address)")
    }
    #expect(try await status(root, { $0.httpMethod = "POST" }).0 == 404)
    let (code, body, response) = try await status(root + "clip.mp4") { $0.setValue("bytes=2-4", forHTTPHeaderField: "Range") }
    #expect(code == 206 && body == "234" && response.value(forHTTPHeaderField: "Content-Range") == "bytes 2-4/10")
    #expect(SiteFiles.range("bytes=8-", size: 10) == 8..<10)
    #expect(SiteFiles.range("bytes=2-99", size: 10) == 2..<10)
    #expect(SiteFiles.range("bytes=10-", size: 10) == nil)
    #expect(SiteFiles.range("bytes=5-2", size: 10) == nil)
}

@MainActor @Test func linksToFoldersLoadTheirOwnFiles() async throws {
    let texts = ["index.html": "<title>Home</title>", "walk/index.html": "<title>Walk</title><link rel=stylesheet href=walk.css>", "walk/walk.css": "p{}"]
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = SiteFiles(files: ItemFiles(texts.map { listedFile($0.key, $0.value, type: $0.key.hasSuffix("css") ? "text/css" : "text/html") }, in: folder) {
        try received(texts[$0.path] ?? "")
    })
    let viewer = try await SiteViewer.open(source, at: "index.html")
    let link = try #require(URL(string: "\(SiteAddress.scheme)://\(source.address.host)/walk#map"))
    try await wait { viewer.view.title == "Home" }
    viewer.view.load(URLRequest(url: link))
    try await wait { viewer.view.title == "Walk" && !viewer.view.isLoading }
    #expect(viewer.view.title == "Walk")
    #expect(viewer.view.url?.absoluteString == "\(SiteAddress.scheme)://\(source.address.host)/walk/#map")
    let style = try #require(listedFile("walk/walk.css", "p{}", type: "text/css").sha256)
    #expect(FileManager.default.fileExists(atPath: folder.appending(path: style).path))
    viewer.view.goBack()
    try await wait { viewer.view.title == "Home" }
    #expect(viewer.view.title == "Home")
}

@MainActor @Test func closingASiteStopsItsDownloads() async throws {
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let (events, report) = AsyncStream.makeStream(of: String.self)
    let source = SiteFiles(files: ItemFiles([listedFile("index.html", "Home", type: "text/html")], in: folder) { _ in
        report.yield("started")
        do { try await Task.sleep(for: .seconds(5)) } catch {
            report.yield("stopped")
            throw error
        }
        report.yield("finished")
        return try received("Home")
    })
    var viewer: SiteViewer? = try await SiteViewer.open(source, at: "index.html")
    var seen = events.makeAsyncIterator()
    #expect(await seen.next() == "started")
    #expect(viewer != nil)
    viewer = nil
    #expect(await seen.next() == "stopped")
}

@MainActor @Test func aPageThatFailsToLoadCanBeRetried() async throws {
    let texts = ["index.html": "<title>Home</title>", "walk.html": "<title>Walk</title>"]
    let online = OSAllocatedUnfairLock(initialState: true)
    let folder = scratchFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = SiteFiles(files: ItemFiles(texts.map { listedFile($0.key, $0.value, type: "text/html") }, in: folder) {
        guard online.withLock({ $0 }) else { throw HubError.connection }
        return try received(texts[$0.path] ?? "")
    })
    let viewer = try await SiteViewer.open(source, at: "index.html")
    try await wait { viewer.view.title == "Home" && !viewer.loading }
    online.withLock { $0 = false }
    viewer.view.load(URLRequest(url: try #require(source.address.url(for: "walk.html"))))
    try await wait { viewer.problem != nil }
    #expect(viewer.problem?.message == HubError.connection.rawValue)
    #expect(viewer.view.title == "Home" && viewer.view.url == source.address.url(for: "index.html"))
    viewer.problem = nil
    online.withLock { $0 = true }
    viewer.retry()
    try await wait { viewer.view.title == "Walk" }
    #expect(viewer.view.title == "Walk" && viewer.problem == nil)
    viewer.view.load(URLRequest(url: try #require(source.address.url(for: "about.html"))))
    try await wait { viewer.problem != nil }
    #expect(viewer.problem?.errorCode == SiteProblem.notSaved.errorCode)
    #expect(viewer.view.title == "Walk")
}

@Test func largeRangesArriveInParts() {
    let reply = SiteFiles.Reply(response: HTTPURLResponse(), body: Data(), range: 5..<2_500_000)
    #expect(reply.parts.first?.lowerBound == reply.range.lowerBound && reply.parts.last?.upperBound == reply.range.upperBound)
    #expect(reply.parts.allSatisfy { $0.count <= 1 << 20 })
    #expect(zip(reply.parts, reply.parts.dropFirst()).allSatisfy { $0.upperBound == $1.lowerBound })
    #expect(SiteFiles.Reply(response: HTTPURLResponse(), body: Data(), range: 0..<0).parts.isEmpty)
}
