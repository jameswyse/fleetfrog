import XCTest

@MainActor
final class FleetKeyboardTests: XCTestCase {
    func testMoveBetweenDemoMachinesAndFind() throws {
        let app = XCUIApplication()
        try XCTSkipUnless(app.wait(for: .runningForeground, timeout: 5) && app.navigationBars["MacBook Pro"].waitForExistence(timeout: 5),
                          "Open Fleet in the local demo on a full-screen iPad first.")
        app.typeKey(.downArrow, modifierFlags: [])
        XCTAssertTrue(app.navigationBars["Mac Studio"].waitForExistence(timeout: 4))
        app.typeKey(.upArrow, modifierFlags: [])
        XCTAssertTrue(app.navigationBars["MacBook Pro"].waitForExistence(timeout: 4))
        app.typeKey("f", modifierFlags: .command)
        XCTAssertTrue(app.textFields["Find a machine"].waitForExistence(timeout: 4))
    }
}
