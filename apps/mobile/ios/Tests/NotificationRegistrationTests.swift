import Foundation
import Testing
@testable import MobileNavigation

private let route = "5a0c0f0e-6f5b-4c55-9a35-0d0f6b1f4c11"

private func fields(_ registration: NotificationRegistration) throws -> [String: String] {
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(registration)) as? [String: Any]
    return (object ?? [:]).mapValues { "\($0)" }
}

@Test func registrationCarriesWhatTheHubAccepts() throws {
    let choice = NotificationChoice(route: route, approvals: true)
    let zone = try #require(TimeZone(identifier: "Australia/Brisbane"))
    let sent = try fields(NotificationRegistration(choice, token: Data([0x00, 0x0f, 0xa0, 0xff]), sandbox: true, timeZone: zone))
    #expect(sent == ["token": "000fa0ff", "environment": "sandbox", "route": route, "timeZone": "Australia/Brisbane",
                     "approvals": "1", "resets": "0"])
    let release = try fields(NotificationRegistration(choice, token: Data([1]), sandbox: false, timeZone: zone))
    #expect(release["environment"] == "production")
}

@Test func turningEverythingOffSendsNoDeviceDetails() throws {
    #expect(try fields(.off) == ["approvals": "0", "resets": "0"])
}

@Test func onlyTheHubsOwnAnswersChangeWhatThePhoneRemembers() {
    #expect(RegistrationReply(status: 204) == .saved)
    #expect(RegistrationReply(status: 401) == .signInEnded)
    #expect(RegistrationReply(status: 403) == .notAllowed)
    for status in [nil, 200, 400, 404, 500, 502] { #expect(RegistrationReply(status: status) == .unanswered) }
}

@Test func aSignOutIsFinishedOnlyWhenTheHubSaysSo() {
    #expect(signOutConfirmed(status: 204))
    #expect(signOutConfirmed(status: 401))
    for status in [nil, 200, 404, 500] { #expect(!signOutConfirmed(status: status)) }
}

@Test func choicesSurviveARestartAndDropHubsThatAreOff() {
    var choices = NotificationChoices(saved: nil)
    #expect(!choices.anyOn)
    choices["https://one.example"] = NotificationChoice(route: route, approvals: true)
    choices["https://two.example"] = NotificationChoice(route: "other", resets: false)
    let restored = NotificationChoices(saved: choices.saved)
    #expect(restored == choices)
    #expect(restored["https://one.example"]?[.approvals] == true)
    #expect(restored["https://one.example"]?[.resets] == false)
    #expect(restored["https://two.example"] == nil)
    #expect(NotificationChoices(saved: Data("not json".utf8)) == NotificationChoices(saved: nil))
}

@Test func aNotificationOpensOnlyTheHubItCameFrom() {
    var choices = NotificationChoices(saved: nil)
    choices["https://one.example"] = NotificationChoice(route: route, resets: true)
    let open = NotificationOpen(payload: ["aps": ["alert": ["title": "Codex limit has reset!"]], "route": route, "topic": "resets"])
    #expect(open?.topic == .resets)
    #expect(open.flatMap { choices.origin(route: $0.route) } == "https://one.example")
    choices.keepOnly(["https://two.example"])
    #expect(open.flatMap { choices.origin(route: $0.route) } == nil)
    #expect(!choices.anyOn)
}

@Test func payloadsWithoutAKnownTopicOrRouteAreIgnored() {
    #expect(NotificationOpen(payload: ["route": route, "topic": "alerts"]) == nil)
    #expect(NotificationOpen(payload: ["route": "not-a-uuid", "topic": "approvals"]) == nil)
    #expect(NotificationOpen(payload: ["topic": "approvals"]) == nil)
    #expect(NotificationOpen(payload: ["route": 7, "topic": "approvals"]) == nil)
}
