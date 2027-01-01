import SwiftUI

enum RowHeight: String {
    case comfortable, compact

    static let key = "rowHeight"

    var name: String { self == .compact ? "Compact" : "Comfortable" }

    var insets: EdgeInsets {
        let vertical: CGFloat = self == .compact ? 5 : 12
        return EdgeInsets(top: vertical, leading: 16, bottom: vertical, trailing: 16)
    }

    var title: Font { self == .compact ? .subheadline.weight(.semibold) : .headline }
    var detail: Font { self == .compact ? .footnote : .subheadline }
    var note: Font { self == .compact ? .caption2 : .caption }
}

struct RowHeightButton: View {
    @AppStorage(RowHeight.key) private var height = RowHeight.comfortable

    var body: some View {
        let compact = height == .compact
        Button("Row height", systemImage: compact ? "rectangle.grid.1x2.fill" : "rectangle.grid.1x2") {
            height = compact ? .comfortable : .compact
        }
        .tint(compact ? Color.group("green") : .secondary)
        .accessibilityValue(height.name)
    }
}

private struct FollowsRowHeight: ViewModifier {
    let enabled: Bool
    @AppStorage(RowHeight.key) private var height = RowHeight.comfortable
    @Environment(\.defaultMinListRowHeight) private var shortest

    func body(content: Content) -> some View {
        content
            .environment(\.defaultMinListRowHeight, enabled && height == .compact ? 44 : shortest)
            .environment(\.rowHeight, enabled ? height : .comfortable)
            .simultaneousGesture(MagnifyGesture().onEnded { pinch in
                if pinch.magnification < 0.8 { height = .compact }
                if pinch.magnification > 1.25 { height = .comfortable }
            }, isEnabled: enabled)
    }
}

extension EnvironmentValues {
    @Entry var rowHeight = RowHeight.comfortable
}

extension View {
    func followsRowHeight(_ enabled: Bool = true) -> some View { modifier(FollowsRowHeight(enabled: enabled)) }
}
