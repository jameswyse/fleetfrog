import XCTest

@MainActor
final class FleetKeyboardTests: XCTestCase {
    func testReopenDemoProjectWhileLoading() throws {
        let app = XCUIApplication()
        let project = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "open problem")).firstMatch
        try XCTSkipUnless(app.wait(for: .runningForeground, timeout: 5) && project.waitForExistence(timeout: 4),
                          "Open Projects in the local demo on an iPhone first.")
        project.tap()
        let back = app.navigationBars.buttons["Projects"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        project.tap()
        XCTAssertTrue(app.descendants(matching: .any)["Open problems"].firstMatch.waitForExistence(timeout: 22))
    }

    func testMoveBetweenDemoMachinesAndFind() throws {
        let app = XCUIApplication()
        try XCTSkipUnless(app.wait(for: .runningForeground, timeout: 5) && app.navigationBars["MacBook Pro"].waitForExistence(timeout: 5),
                          "Open Fleet in the local demo on a full-screen iPad first.")
        app.typeKey(.downArrow, modifierFlags: [])
        XCTAssertTrue(app.navigationBars["Mac Studio"].waitForExistence(timeout: 4))
        let elements = app.descendants(matching: .any)
        XCTAssertTrue(elements["Performance"].firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(elements["3 agents running"].exists)
        XCTAssertFalse(elements["1 repo needs attention"].exists)
        XCTAssertFalse(app.navigationBars["Mac Studio"].buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Share")).firstMatch.exists)
        app.typeKey(.upArrow, modifierFlags: [])
        XCTAssertTrue(app.navigationBars["MacBook Pro"].waitForExistence(timeout: 4))
        app.typeKey("f", modifierFlags: .command)
        XCTAssertTrue(app.textFields["Find a machine"].waitForExistence(timeout: 4))
    }
}
