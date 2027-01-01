import Foundation
import WebKit

struct SiteAddress {
    static let scheme = "fleetfrog-library"

    let host: String

    func url(for path: String) -> URL? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).map {
            $0.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? ""
        }
        return URL(string: "\(Self.scheme)://\(host)/" + parts.joined(separator: "/"))
    }

    func contains(_ url: URL) -> Bool {
        url.scheme?.lowercased() == Self.scheme && url.host()?.lowercased() == host.lowercased()
            && url.user == nil && url.password == nil && url.port == nil
    }

    func path(in url: URL) -> String? {
        let encoded = url.path(percentEncoded: true)
        guard contains(url), encoded.hasPrefix("/") else { return nil }
        let names = encoded.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
            .map { String($0).removingPercentEncoding }
        guard names.allSatisfy({ name in
            guard let name else { return false }
            return name != "." && name != ".." && !name.contains("/") && !name.contains("\\") && !name.contains("\0")
        }) else { return nil }
        return names.compactMap { $0 }.joined(separator: "/")
    }
}

struct SiteProblem: CustomNSError, LocalizedError {
    static let errorDomain = SiteAddress.scheme
    static let notSaved = SiteProblem(errorCode: 404, message: "This page isn't in the saved site.")

    let errorCode: Int
    let message: String

    var errorDescription: String? { message }
    var errorUserInfo: [String: Any] { [NSLocalizedDescriptionKey: message] }
}

@MainActor
final class SiteFiles: NSObject, WKURLSchemeHandler {
    let address: SiteAddress
    private let files: ItemFiles
    private let drawing: String?
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(files: ItemFiles, drawing: String? = nil) {
        address = SiteAddress(host: UUID().uuidString.lowercased())
        self.files = files
        self.drawing = drawing
    }

    static let policy: String = {
        let own = SiteAddress.scheme + ":"
        return ["default-src 'none'", "script-src 'none'", "object-src 'none'", "form-action 'none'",
                "img-src \(own) data:", "style-src \(own) 'unsafe-inline'", "font-src \(own) data:",
                "media-src \(own)", "frame-src \(own)", "base-uri \(own)",
                "sandbox allow-same-origin allow-popups"].joined(separator: "; ")
    }()

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        tasks[id] = Task {
            do {
                let reply = try await reply(to: task.request)
                guard !Task.isCancelled else { return }
                task.didReceive(reply.response)
                for part in reply.parts {
                    task.didReceive(reply.body.subdata(in: part))
                    await Task.yield()
                    guard !Task.isCancelled else { return }
                }
                task.didFinish()
            } catch {
                guard !Task.isCancelled else { return }
                task.didFailWithError(error as? SiteProblem ?? SiteProblem(errorCode: 1, message: error.localizedDescription))
            }
            tasks[id] = nil
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        tasks.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    func stopAll() {
        tasks.values.forEach { $0.cancel() }
        tasks = [:]
    }

    func folder(at url: URL) -> URL? {
        guard let path = address.path(in: url), !path.isEmpty, !path.hasSuffix("/"),
              files.file(at: path) == nil, index(of: path + "/") != nil,
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.percentEncodedPath += "/"
        return parts.url
    }

    struct Reply {
        let response: HTTPURLResponse
        let body: Data
        let range: Range<Int>

        var parts: [Range<Int>] {
            stride(from: range.lowerBound, to: range.upperBound, by: 1 << 20).map { $0..<min($0 + (1 << 20), range.upperBound) }
        }
    }

    func reply(to request: URLRequest) async throws -> Reply {
        guard (request.httpMethod ?? "GET") == "GET", let url = request.url, let path = address.path(in: url)
        else { throw SiteProblem.notSaved }
        if path.isEmpty, let drawing, let source = address.url(for: drawing) {
            return Self.reply(url, status: 200, headers: ["Content-Type": "text/html; charset=utf-8"],
                              body: Data(Self.page(showing: source, named: drawing).utf8))
        }
        guard let file = files.file(at: path) ?? index(of: path) ?? index(of: path + "/"),
              !file.missing, !file.deleted
        else { throw SiteProblem.notSaved }
        let data = try Data(contentsOf: try await files.open(file.path), options: .mappedIfSafe)
        guard !isStreamingPlaylist(data) else { throw SiteProblem.notSaved }
        let text = file.mediaType.hasPrefix("text/") ? "; charset=utf-8" : ""
        var headers = ["Content-Type": file.mediaType + text, "Accept-Ranges": "bytes"]
        guard let range = Self.range(request.value(forHTTPHeaderField: "Range"), size: data.count) else {
            return Self.reply(url, status: 200, headers: headers, body: data)
        }
        headers["Content-Range"] = "bytes \(range.lowerBound)-\(range.upperBound - 1)/\(data.count)"
        return Self.reply(url, status: 206, headers: headers, body: data, range: range)
    }

    private func index(of folder: String) -> LibraryFile? {
        guard folder.isEmpty || folder.hasSuffix("/") else { return nil }
        return files.file(at: folder + "index.html") ?? files.file(at: folder + "index.htm")
    }

    static func range(_ header: String?, size: Int) -> Range<Int>? {
        guard let match = header?.wholeMatch(of: /bytes=(\d+)-(\d*)/), let start = Int(match.1), start < size
        else { return nil }
        guard !match.2.isEmpty else { return start..<size }
        guard let last = Int(match.2), last >= start else { return nil }
        return start..<(min(last, size - 1) + 1)
    }

    private static func page(showing source: URL, named path: String) -> String {
        let name = (path.split(separator: "/").last ?? "").replacing("&", with: "&amp;").replacing("\"", with: "&quot;").replacing("<", with: "&lt;")
        return """
        <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=8">
        <style>html,body{margin:0;min-height:100%;background:#fff}body{display:grid;place-items:center;min-height:100vh}\
        img{width:100%;max-height:100vh;object-fit:contain}</style><img alt="\(name)" src="\(source.absoluteString)">
        """
    }

    private static func reply(_ url: URL, status: Int, headers: [String: String], body: Data, range: Range<Int>? = nil) -> Reply {
        let range = range ?? 0..<body.count
        let fixed = ["Content-Length": String(range.count), "Content-Security-Policy": policy,
                     "X-Content-Type-Options": "nosniff", "X-DNS-Prefetch-Control": "off",
                     "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"]
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: headers.merging(fixed) { _, own in own })
        return Reply(response: response ?? HTTPURLResponse(), body: body, range: range)
    }
}
