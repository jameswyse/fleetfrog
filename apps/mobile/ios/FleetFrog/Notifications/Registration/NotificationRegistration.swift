import Foundation

struct NotificationRegistration: Encodable, Equatable {
    private(set) var token, environment, route, timeZone: String?
    let approvals, resets: Bool

    static let off = NotificationRegistration(approvals: false, resets: false)

    private init(approvals: Bool, resets: Bool) {
        self.approvals = approvals
        self.resets = resets
    }

    init(_ choice: NotificationChoice, token: Data, sandbox: Bool, timeZone: TimeZone = .current) {
        self.init(approvals: choice.approvals, resets: choice.resets)
        self.token = token.map { String(format: "%02x", $0) }.joined()
        environment = sandbox ? "sandbox" : "production"
        route = choice.route
        self.timeZone = timeZone.identifier
    }
}

enum RegistrationReply: Equatable {
    case saved, signInEnded, notAllowed, unanswered

    init(status: Int?) {
        switch status {
        case 204: self = .saved
        case 401: self = .signInEnded
        case 403: self = .notAllowed
        default: self = .unanswered
        }
    }
}
