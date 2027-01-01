import SwiftUI

struct ListWithoutLines<Selection: Hashable, Content: View>: View {
    private let selection: Binding<Selection?>?
    private let content: Content

    init(selection: Binding<Selection?>?, @ViewBuilder content: () -> Content) {
        self.selection = selection
        self.content = content()
    }

    var body: some View {
        List(selection: selection) { content.listRowSeparator(.hidden) }
    }
}

extension ListWithoutLines where Selection == Never {
    init(@ViewBuilder content: () -> Content) {
        self.init(selection: nil, content: content)
    }
}
