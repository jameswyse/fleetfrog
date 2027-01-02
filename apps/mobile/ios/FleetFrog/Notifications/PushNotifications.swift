import UIKit
import UserNotifications

@MainActor @Observable
final class PushNotifications {
    static let shared = PushNotifications()

    enum Change {
        case saved, declined, needsConsent, turnedOffInSettings
        case failed(String)
    }

    private static let key = "notificationChoices"
    private static let appleProblem = "Couldn't register this device with Apple. Try again."

    private(set) var choices = NotificationChoices(saved: UserDefaults.standard.data(forKey: key))
    var opened: NotificationOpen?
    @ObservationIgnored private var waiting: [UUID: CheckedContinuation<Data?, Never>] = [:]
    @ObservationIgnored private var turn: Task<Void, Never>?

    func origin(for open: NotificationOpen) -> String? { choices.origin(route: open.route) }

    func set(_ topic: NotificationTopic, on: Bool, for hub: Hub) async -> Change {
        await inTurn {
            if on, let stopped = await self.refusal(from: hub) { return stopped }
            var next = self.choices[hub.origin] ?? NotificationChoice(route: UUID().uuidString.lowercased())
            next[topic] = on
            guard let registration = await self.registration(next) else { return .failed(Self.appleProblem) }
            switch await self.send(registration, to: hub) {
            case .saved: break
            case .signInEnded where !next.isOn, .notAllowed where !next.isOn: break
            case .signInEnded: return .failed(HubError.expired.rawValue)
            case .notAllowed: return .needsConsent
            case .unanswered: return .failed(HubError.connection.rawValue)
            }
            self.keep(next, for: hub.origin)
            return .saved
        }
    }

    func moved(to hub: Hub) async -> Bool {
        await inTurn {
            guard var choice = self.choices[hub.origin] else { return true }
            choice.route = UUID().uuidString.lowercased()
            guard let registration = await self.registration(choice) else { return false }
            switch await self.send(registration, to: hub) {
            case .saved: self.keep(choice, for: hub.origin)
            case .signInEnded, .notAllowed: self.keep(nil, for: hub.origin)
            case .unanswered: return false
            }
            return true
        }
    }

    func forget(_ origin: String) {
        keep(nil, for: origin)
        Task { await clearDelivered() }
    }

    func refresh(_ hubs: [Hub]) async {
        await inTurn {
            var kept = self.choices
            kept.keepOnly(hubs.map(\.origin))
            self.store(kept)
            await self.clearDelivered()
            let permitted = ![.denied, .notDetermined].contains(await self.permission())
            for hub in hubs {
                guard let choice = self.choices[hub.origin],
                      let registration = permitted ? await self.registration(choice) : .off else { continue }
                switch await self.send(registration, to: hub) {
                case .saved: if !permitted { self.keep(nil, for: hub.origin) }
                case .signInEnded, .notAllowed: self.keep(nil, for: hub.origin)
                case .unanswered: break
                }
            }
        }
    }

    func registered(_ token: Data?) {
        let asked = waiting
        waiting = [:]
        for request in asked.values { request.resume(returning: token) }
    }

    private func refusal(from hub: Hub) async -> Change? {
        struct Consent: Decodable { let allowed: Bool }
        guard let reply = await hub.answer("/notifications") else { return .failed(HubError.connection.rawValue) }
        if reply.status == 401 { return .failed(HubError.expired.rawValue) }
        guard reply.status == 200, let consent = try? JSONDecoder().decode(Consent.self, from: reply.data)
        else { return .failed(HubError.connection.rawValue) }
        guard consent.allowed else { return .needsConsent }
        switch await permission() {
        case .denied: return .turnedOffInSettings
        case .notDetermined:
            let allowed = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert])
            return allowed == true ? nil : .declined
        default: return nil
        }
    }

    private func permission() async -> UNAuthorizationStatus {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func registration(_ choice: NotificationChoice) async -> NotificationRegistration? {
        guard choice.isOn else { return .off }
        guard let token = await deviceToken() else { return nil }
        #if DEBUG
        return NotificationRegistration(choice, token: token, sandbox: true)
        #else
        return NotificationRegistration(choice, token: token, sandbox: false)
        #endif
    }

    private func send(_ registration: NotificationRegistration, to hub: Hub) async -> RegistrationReply {
        guard let body = try? JSONEncoder().encode(registration) else { return .unanswered }
        return RegistrationReply(status: await hub.answer("/notifications", body: body)?.status)
    }

    private func deviceToken() async -> Data? {
        let request = UUID()
        UIApplication.shared.registerForRemoteNotifications()
        return await withCheckedContinuation { continuation in
            waiting[request] = continuation
            Task {
                try? await Task.sleep(for: .seconds(10))
                waiting.removeValue(forKey: request)?.resume(returning: nil)
            }
        }
    }

    private func keep(_ choice: NotificationChoice?, for origin: String) {
        var next = choices
        next[origin] = choice
        store(next)
    }

    private func store(_ next: NotificationChoices) {
        guard next != choices else { return }
        let stopped = choices.anyOn && !next.anyOn
        choices = next
        UserDefaults.standard.set(next.saved, forKey: Self.key)
        if stopped { UIApplication.shared.unregisterForRemoteNotifications() }
    }

    private func clearDelivered() async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications().map {
            (id: $0.request.identifier, open: NotificationOpen(payload: $0.request.content.userInfo))
        }
        let stale = delivered.filter { item in item.open.map { origin(for: $0) == nil } ?? false }
        if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale.map(\.id)) }
    }

    private func inTurn<Value: Sendable>(_ work: @escaping @MainActor () async -> Value) async -> Value {
        let earlier = turn
        let task = Task {
            await earlier?.value
            return await work()
        }
        turn = Task { _ = await task.value }
        return await task.value
    }
}
