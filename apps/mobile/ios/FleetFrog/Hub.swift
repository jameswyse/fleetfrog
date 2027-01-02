import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

struct Hub: Codable, Identifiable, Hashable {
    let origin: String
    let token: String
    var id: String { origin }

    static func address(_ input: String) throws -> String {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        #if DEBUG && targetEnvironment(simulator)
        if trimmed == "http://127.0.0.1:57420" { return trimmed }
        #endif
        let address = trimmed.contains("://") ? trimmed : "https://" + trimmed
        guard var parts = URLComponents(string: address), parts.scheme?.lowercased() == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.path)
        else { throw HubError.address }
        parts.path = ""
        parts.scheme = "https"
        parts.host = host.lowercased()
        if parts.port == 443 { parts.port = nil }
        guard let url = parts.url else { throw HubError.address }
        return url.absoluteString
    }

    func url(_ path: String) throws -> URL {
        guard let url = URL(string: origin + path) else { throw HubError.address }
        return url
    }

    func read<T: Decodable>(_ path: String, as: T.Type) async throws -> T {
        let data = try await request(path)
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch is DecodingError { throw HubError.reply }
    }

    func readLive(_ receive: @MainActor (LiveBatch) -> Void) async throws {
        let (bytes, response) = try await Self.liveSession.bytes(for: authenticated("/live"))
        defer { bytes.task.cancel() }
        await heard(response)
        try check(response, path: "/live")
        let decoder = JSONDecoder()
        for try await line in bytes.lines {
            try Task.checkCancellation()
            if !line.isEmpty {
                let batch = try decoder.decode(LiveBatch.self, from: Data(line.utf8))
                await receive(batch)
            }
        }
    }

    private func authenticated(_ path: String) throws -> URLRequest {
        var request = URLRequest(url: try url("/mobile/v1" + path), timeoutInterval: 20)
        if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        return request
    }

    func request(_ path: String, body: [String: String]? = nil) async throws -> Data {
        try await post(path, body: body.map { try JSONEncoder().encode($0) })
    }

    func searchLibrary(_ search: LibrarySearch) async throws -> LibraryPage {
        let data = try await post("/library/search", body: JSONEncoder().encode(search))
        do { return try JSONDecoder().decode(LibraryPage.self, from: data) }
        catch is DecodingError { throw HubError.reply }
    }

    func libraryFolder(_ folder: String?, after cursor: String?) async throws -> LibraryPage {
        try await read("/library/folders" + (folder.map { "/" + $0 } ?? "") + LibraryPage.query(after: cursor), as: LibraryPage.self)
    }

    func changeLibrary(_ request: LibraryRequest) async -> LibraryReply {
        guard let body = try? JSONEncoder().encode(request.body),
              let (data, response) = try? await reply(request.path, body: body),
              let http = response as? HTTPURLResponse else { return .lost }
        return LibraryReply(status: http.statusCode, body: data)
    }

    func comments(on item: String, _ comment: String = "", body: Data? = nil) async -> CommentsReply {
        guard let (data, response) = try? await reply("/library/items/" + item + "/comments" + comment, body: body),
              let http = response as? HTTPURLResponse else { return .failed(.lost) }
        return CommentsReply(status: http.statusCode, body: data)
    }

    func libraryAccess() async throws -> LibraryEditAccess {
        struct Account: Decodable { let canOrganizeLibrary: Bool? }
        let version = try await Hub(origin: origin, token: "").read("", as: MobileVersion.self)
        guard version.features?.contains("libraryEdits") == true else { return .hidden }
        return try await read("/sign-in", as: Account.self).canOrganizeLibrary == true ? .allowed : .readOnly
    }

    func latest(_ entry: LibraryEntry, named name: String) async throws -> LibraryEntry? {
        guard entry.opensAsFolder else { return try await libraryItem(entry.id).entry }
        do {
            if let listed = try await find(entry.id, in: { try await libraryFolder(entry.parent, after: $0) }) { return listed }
        } catch HubError.missing {}
        guard var search = LibrarySearch(text: name, kind: nil) else { return nil }
        return try await find(entry.id) { cursor in
            search.after = cursor
            return try await searchLibrary(search)
        }
    }

    private func find(_ id: String, in page: (String?) async throws -> LibraryPage) async throws -> LibraryEntry? {
        var cursor: String?
        repeat {
            let found = try await page(cursor)
            if let match = found.rows.first(where: { $0.id == id }) { return match }
            cursor = found.next
        } while cursor != nil
        return nil
    }

    func answer(_ path: String, body: Data? = nil) async -> (status: Int, data: Data)? {
        guard let (data, response) = try? await reply(path, body: body),
              let http = response as? HTTPURLResponse else { return nil }
        return (http.statusCode, data)
    }

    private func post(_ path: String, body: Data?) async throws -> Data {
        let (data, response) = try await reply(path, body: body)
        try check(response, path: path)
        return data
    }

    private func reply(_ path: String, body: Data? = nil) async throws -> (Data, URLResponse) {
        var request = try authenticated(path)
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, response) = try await Self.session.data(for: request)
        await heard(response)
        return (data, response)
    }

    private func heard(_ response: URLResponse) async {
        guard !token.isEmpty, let http = response as? HTTPURLResponse,
              let reply = OfflineStore.Reply(status: http.statusCode, expires: http.value(forHTTPHeaderField: "fleetfrog-expires-at"),
                                             signIn: http.value(forHTTPHeaderField: "fleetfrog-sign-in")) else { return }
        await OfflineStore.shared.heard(reply, from: signIn)
    }

    func libraryVersions(of item: String, after cursor: String?) async throws -> HubPage<LibraryVersion> {
        try await read("/library/items/" + item + "/versions" + LibraryPage.query(after: cursor), as: HubPage<LibraryVersion>.self)
    }

    func libraryItem(_ id: String, version: Int? = nil) async throws -> LibraryItem {
        guard UUID(uuidString: id) != nil else { throw HubError.missing }
        let path = "/library/items/" + id + (version.map { "/versions/\($0)" } ?? "")
        let (data, response) = try await reply(path)
        if let http = response as? HTTPURLResponse, let removed = libraryRemoval(status: http.statusCode, body: data) { throw removed }
        try check(response, path: path)
        do { return try JSONDecoder().decode(LibraryItem.self, from: data) }
        catch is DecodingError { throw HubError.reply }
    }

    func picture(_ address: String) async throws -> Data {
        try await request(try Self.path(address, within: ["/library/items/", "/library/icons/", "/machine-icons/"]))
    }

    func download(_ file: LibraryFile) async throws -> URL {
        guard let address = file.url else { throw LibraryFileError.unavailable }
        let path = try Self.path(address, within: ["/library/items/"])
        let (place, response) = try await Self.downloadSession.download(for: authenticated(path))
        await heard(response)
        do { try check(response, path: path) } catch {
            try? FileManager.default.removeItem(at: place)
            throw error
        }
        return place
    }

    private static func path(_ address: String, within places: [String]) throws -> String {
        let base = "/mobile/v1"
        guard places.contains(where: { address.hasPrefix(base + $0) }) else { throw HubError.reply }
        return String(address.dropFirst(base.count))
    }

    private func check(_ response: URLResponse, path: String) throws {
        guard let http = response as? HTTPURLResponse else { throw HubError.connection }
        if http.statusCode == 404 && !path.contains("/sessions/") && !path.contains("/projects/") && !path.contains("/machines/") && !path.hasPrefix("/library/") { throw HubError.version }
        if http.statusCode == 404 { throw HubError.missing }
        if http.statusCode == 400 && path.contains("/library/") { throw HubError.cursor }
        if http.statusCode == 401 { throw HubError.expired }
        guard (200...299).contains(http.statusCode) else { throw HubError.connection }
    }

    private static let session = makeSession(limited: true)
    private static let liveSession = makeSession(limited: false)
    private static let downloadSession = makeSession(limited: false)

    private static func makeSession(limited: Bool) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        if limited { config.timeoutIntervalForResource = 20 }
        config.urlCache = nil
        return URLSession(configuration: config, delegate: DirectRequests(), delegateQueue: nil)
    }
}

private final class DirectRequests: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

enum HubKeychain {
    static let signedIn = "hubs"

    private static func query(_ list: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.fleetfrog.app",
         kSecAttrAccount as String: list]
    }

    static func load(_ list: String = signedIn) throws -> [Hub] {
        var search = query(list)
        search[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = result as? Data else { throw HubError.storage }
        return try JSONDecoder().decode([Hub].self, from: data).filter {
            (try? Hub.address($0.origin)) == $0.origin
        }
    }

    static func save(_ hubs: [Hub]) throws { try save(hubs, in: signedIn) }

    static func save(_ hubs: [Hub], in list: String) throws {
        let query = query(list)
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(hubs),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound,
              SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) == errSecSuccess
        else { throw HubError.storage }
    }
}

struct MobileVersion: Decodable {
    let version: Int
    let features: [String]?
}

struct SignIn {

    private struct Access: Decodable { let token: String }

    private let hub: Hub
    private let verifier = encode(SymmetricKey(size: .bits256))
    private let state = encode(SymmetricKey(size: .bits256))

    init(address: String) throws {
        hub = Hub(origin: try Hub.address(address), token: "")
    }

    private static func encode(_ bytes: some ContiguousBytes) -> String {
        bytes.withUnsafeBytes { Data($0) }.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    func start() async throws -> URL {
        let data = try await hub.request("")
        guard let version = try? JSONDecoder().decode(MobileVersion.self, from: data), version.version == 1
        else { throw HubError.version }
        let challenge = Self.encode(SHA256.hash(data: Data(verifier.utf8)))
        let notifications = version.features?.contains("notifications") == true ? "&notifications=1" : ""
        return try hub.url("/mobile/connect?challenge=\(challenge)&state=\(state)" + notifications)
    }

    func complete(_ url: URL) async throws -> Hub {
        let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        func value(_ key: String) -> String? {
            let matches = parts?.queryItems?.filter { $0.name == key }
            return matches?.count == 1 ? matches?.first?.value : nil
        }
        guard url.scheme == "dev.fleetfrog.app", url.host == nil, url.path == "/connected",
              value("state") == state, value("iss") == hub.origin, let code = value("code")
        else { throw HubError.signIn }
        let device = await MainActor.run { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }
        let data = try await hub.request("/token", body: ["code": code, "verifier": verifier, "device": device])
        let access = try JSONDecoder().decode(Access.self, from: data)
        return Hub(origin: hub.origin, token: access.token)
    }
}
