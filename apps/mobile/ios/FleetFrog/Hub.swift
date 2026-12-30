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
        return try JSONDecoder().decode(T.self, from: data)
    }

    func request(_ path: String, body: [String: String]? = nil) async throws -> Data {
        var request = URLRequest(url: try url("/mobile/v1" + path), timeoutInterval: 20)
        if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw HubError.connection }
        if http.statusCode == 404 && !path.contains("/sessions/") && !path.contains("/projects/") && !path.contains("/machines/") { throw HubError.version }
        if http.statusCode == 404 { throw HubError.missing }
        if http.statusCode == 401 { throw HubError.expired }
        guard (200...299).contains(http.statusCode) else { throw HubError.connection }
        return data
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: DirectRequests(), delegateQueue: nil)
    }()
}

private final class DirectRequests: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

enum HubError: String, LocalizedError {
    case address = "Enter your hub's HTTPS address without a path."
    case missing = "This item is no longer available."
    case connection = "Can't reach the hub. Check the address and your network, then try again."
    case version = "This hub doesn't offer mobile access. Check the address or update the hub."
    case expired = "Your sign-in has ended. Sign in again."
    case signIn = "Couldn't verify the sign-in. Start again from this device."
    case storage = "Couldn't open the Keychain. Unlock your device and try again."

    var errorDescription: String? { rawValue }
}

enum HubKeychain {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.fleetfrog.app",
         kSecAttrAccount as String: "hubs"]
    }

    static func load() throws -> [Hub] {
        var search = query
        search[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = result as? Data else { throw HubError.storage }
        return try JSONDecoder().decode([Hub].self, from: data).filter {
            (try? Hub.address($0.origin)) == $0.origin
        }
    }

    static func save(_ hubs: [Hub]) throws {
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

struct SignIn {
    private struct Version: Decodable { let version: Int }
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
        guard (try? JSONDecoder().decode(Version.self, from: data))?.version == 1
        else { throw HubError.version }
        let challenge = Self.encode(SHA256.hash(data: Data(verifier.utf8)))
        return try hub.url("/mobile/connect?challenge=\(challenge)&state=\(state)")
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
