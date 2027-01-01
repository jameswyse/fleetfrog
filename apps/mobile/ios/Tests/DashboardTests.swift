import Foundation
import Testing
@testable import MobileNavigation

@Test func uploadedProjectPicturesUseTheDashboardFormat() {
    let png = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAMAAACdt4HsAAAAA1BMVEUkgXNzqlpqAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAG0lEQVRYhe3BgQAAAADDoPlT3+AEVQEAAAB0DRBAAAGx1LfoAAAAAElFTkSuQmCC"
    #expect(Dashboard.picture("data:image/png;base64," + png) == Data(base64Encoded: png))
    #expect(Dashboard.picture("data:image/png;base64,abc") == nil)
    #expect(Dashboard.picture("https://example.org/picture.png") == nil)
    #expect(Dashboard.picture("origami") == nil)
}

@Test func machineDrawingsAreNamedAfterTheDashboardsChoice() {
    #expect(Dashboard.drawing("nas-8") == "device_nas_8")
    #expect(Dashboard.drawing("server") == "device_server")
    #expect(Dashboard.drawing("../server") == nil)
    #expect(Dashboard.drawing("") == nil)
}
