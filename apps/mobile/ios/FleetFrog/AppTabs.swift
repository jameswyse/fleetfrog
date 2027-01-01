import SwiftUI

extension EnvironmentValues {
    @Entry var tabReturn = 0
    @Entry var tabBarHeight: CGFloat = 0
    @Entry var readers: Binding<Set<UUID>> = .constant([])
    @Entry var accountOpen: Binding<Bool> = .constant(false)
}

private struct FullHeightReading: ViewModifier {
    @Environment(\.readers) private var readers
    @Environment(\.horizontalSizeClass) private var width
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .onAppear { update(width) }
            .onChange(of: width) { _, width in update(width) }
            .onDisappear { readers.wrappedValue.remove(id) }
    }

    private func update(_ width: UserInterfaceSizeClass?) {
        if width == .compact { readers.wrappedValue.insert(id) } else { readers.wrappedValue.remove(id) }
    }
}

extension View {
    func hidesTabsWhileReading() -> some View { modifier(FullHeightReading()) }
}

struct AccountButton: View {
    @Environment(\.accountOpen) private var accountOpen

    var body: some View {
        Button { accountOpen.wrappedValue = true } label: {
            Art("frog_wink").frame(width: 34, height: 30)
        }
        .accessibilityLabel("Account")
    }
}

struct AppTabs<FleetContent: View, WorkContent: View, LibraryContent: View>: View {
    static var library: String { "Library" }

    let hasLibrary: Bool
    @Binding var selection: String
    @State private var barHeight: CGFloat = 0
    @State private var noticeHeight: CGFloat = 0
    @State private var readers: Set<UUID> = []
    @State private var returns: [String: Int] = [:]
    @ViewBuilder var fleet: () -> FleetContent
    @ViewBuilder var work: (Work) -> WorkContent
    @ViewBuilder var library: () -> LibraryContent

    private var names: [String] {
        ["Fleet", Work.usage.rawValue] + (hasLibrary ? [Self.library] : []) + [Work.projects.rawValue, Work.pulls.rawValue]
    }

    private var shown: Binding<String> {
        Binding(get: { names.contains(selection) ? selection : "Fleet" }, set: { selection = $0 })
    }

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width >= 960
            let showBar = !wide && readers.isEmpty && geometry.safeAreaInsets.bottom < 80
            HStack(spacing: 0) {
                if wide {
                    VStack(spacing: 12) {
                        destinations(wide: true)
                        Spacer()
                    }
                    .padding(.top, 24)
                    .frame(width: 110)
                    Divider()
                }
                TabView(selection: shown) {
                    fleet()
                        .environment(\.tabReturn, returns["Fleet", default: 0])
                        .toolbar(.hidden, for: .tabBar)
                        .tag("Fleet")
                    if hasLibrary {
                        library()
                            .environment(\.tabReturn, returns[Self.library, default: 0])
                            .toolbar(.hidden, for: .tabBar)
                            .tag(Self.library)
                    }
                    ForEach(Work.allCases, id: \.self) { item in
                        work(item)
                            .environment(\.tabReturn, returns[item.rawValue, default: 0])
                            .toolbar(.hidden, for: .tabBar)
                            .tag(item.rawValue)
                    }
                }
                .tabViewStyle(.tabBarOnly)
                .environment(\.readers, $readers)
                .environment(\.tabBarHeight, showBar ? barHeight : 0)
                .contentMargins(.bottom, showBar || noticeHeight > 0 ? (showBar ? barHeight + 8 : 0) + noticeHeight : nil, for: .scrollContent)
                .overlay(alignment: .bottom) {
                    VStack(spacing: 4) {
                        LibraryNoticeBar().onGeometryChange(for: CGFloat.self) { $0.size.height } action: { noticeHeight = $0 }
                        if showBar {
                            HStack(spacing: 0) { destinations(wide: false) }
                                .padding(.horizontal, 6)
                                .padding(.vertical, 5)
                                .background(.regularMaterial, in: Capsule())
                                .shadow(color: .black.opacity(0.1), radius: 10, y: 3)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 4)
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { barHeight = $0 }
                        }
                    }
                }
            }
        }
    }

    private func destinations(wide: Bool) -> some View {
        ForEach(names, id: \.self) { name in
            let selected = shown.wrappedValue == name
            Button {
                if selected { returns[name, default: 0] += 1 }
                else { selection = name }
            } label: {
                VStack(spacing: 2) {
                    Image("Tab" + name + (selected ? "Selected" : ""))
                        .renderingMode(.template)
                    Text(name)
                        .font(wide ? .subheadline : .caption)
                        .fontWeight(selected ? .bold : .medium)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .minimumScaleFactor(0.8)
                }
                .frame(maxWidth: .infinity, minHeight: 54)
                .foregroundStyle(selected ? Color.pond(0x14693e, 0x90e889) : Color.pond(0x52615a, 0xb3beb6))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(name == "PRs" ? "Pull requests" : name)
            .accessibilityShowsLargeContentViewer()
            .accessibilityAddTraits(selected ? .isSelected : [])
        }
    }
}
