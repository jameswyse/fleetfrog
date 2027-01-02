import SwiftUI

struct AgentMark: View {
    let tool: String
    var size: CGFloat = 25

    var body: some View {
        if let brand = Brand.of(tool: tool),
            let path = Bundle.main.path(forResource: "agent_\(brand)_day", ofType: "png", inDirectory: "drawable-nodpi"),
            let mark = UIImage(contentsOfFile: path) {
            Image(uiImage: mark).renderingMode(.template).resizable().scaledToFit()
                .foregroundStyle(Color.brand(tool)).frame(width: size, height: size).accessibilityHidden(true)
        }
    }
}
