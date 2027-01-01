import Foundation
import Observation

enum HubError: String, LocalizedError {
    case address = "Enter your hub's HTTPS address without a path."
    case missing = "This item is no longer available."
    case removed = "This file is no longer in your Library."
    case versionRemoved = "This version is no longer available."
    case cursor = "This list has changed. Try again."
    case connection = "Can't reach the hub. Check the address and your network, then try again."
    case reply = "Couldn't read the hub's reply."
    case version = "This hub doesn't offer mobile access. Check the address or update the hub."
    case expired = "Your sign-in has ended. Sign in again."
    case signIn = "Couldn't verify the sign-in. Start again from this device."
    case storage = "Couldn't open the Keychain. Unlock your device and try again."

    var errorDescription: String? { rawValue }
}

@MainActor @Observable
final class PageLoad<Value> {
    private(set) var value: Value?
    private(set) var problem: String?

    private var generation = 0

    func show(_ value: Value) { self.value = value }

    func load(_ read: @MainActor () async throws -> Value) async {
        let earlierProblem = problem
        problem = nil
        generation += 1
        let current = generation
        do {
            let result = try await read()
            try Task.checkCancellation()
            guard current == generation else { return }
            value = result
            problem = nil
        } catch {
            guard current == generation else { return }
            if Task.isCancelled || error is CancellationError {
                if value == nil { problem = earlierProblem ?? "Loading stopped." }
            } else {
                if let error = error as? HubError, [.expired, .removed].contains(error) { value = nil }
                problem = error.localizedDescription
            }
        }
    }
}
