import SwiftUI

private enum Turn: Identifiable {
    case message(Conversation.Message)
    case steps([Conversation.Step])

    var id: Int {
        switch self {
        case .message(let message): message.ordinal
        case .steps(let steps): steps.first?.ordinal ?? -1
        }
    }
}

private func joined(_ earlier: [Turn], _ later: [Turn]) -> [Turn] {
    guard case .steps(let first) = earlier.last, case .steps(let second) = later.first else {
        return earlier + later
    }
    return Array(earlier.dropLast()) + [.steps(first + second)] + Array(later.dropFirst())
}

struct SessionScreen: View {
    @Environment(\.tabBarHeight) private var tabBarHeight
    let hub: Hub
    let session: Recent.Session
    @Environment(\.scenePhase) private var phase
    @State private var turns: [Turn] = []
    @State private var next: Int? = 0
    @State private var previous: Int?
    @State private var canJump = false
    @State private var loading = false
    @State private var problem: String?
    @State private var request = 0
    @State private var completed: Int?
    @State private var jumpError: String?
    @State private var refreshError: String?
    @State private var latest = false
    @State private var earlier = false
    @State private var atEnd = false
    @Environment(\.horizontalSizeClass) private var width
    @State private var scrolled = false
    @State private var titleHeight: CGFloat = 0
    @State private var moving = false
    @State private var pulled = false
    @State private var refreshing = false
    @State private var position = ScrollPosition(edge: .top)
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        Group {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    VStack(alignment: .leading, spacing: 8) {
                        if width == .compact {
                            Text(session.name).font(.title2.bold())
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { titleHeight = $0 }
                        }
                        HStack {
                            AgentMark(tool: session.tool)
                            Text(agentName(session.tool) + " · " + session.machine)
                                .foregroundStyle(.secondary).font(.subheadline)
                        }
                    }.accessibilityElement(children: .combine)
                    if let refreshError {
                        Text(refreshError)
                        Button("Try again") { Task { await refresh() } }
                    }
                    if previous != nil {
                        if earlier, let problem { Text(problem) }
                        if loading && earlier { ProgressView() }
                        else {
                            Button(earlier && problem != nil ? "Try again" : "Read earlier") {
                                earlier = true
                                request += 1
                            }.disabled(loading)
                        }
                    }
                    ForEach(Array(turns.enumerated()), id: \.element.id) { [turns] index, turn in
                        switch turn {
                        case .message(let message):
                            messageBody(message).padding(.top, gap(before: message, after: index > 0 ? turns[index - 1] : nil))
                        case .steps(let steps):
                            DisclosureGroup {
                                ForEach(steps) { step in
                                    VStack(alignment: .leading, spacing: 3) {
                                        if steps.count > 1 || step.failed || step.summary.isEmpty {
                                            Text(step.failed ? step.name + " failed" : step.name)
                                                .foregroundStyle(step.failed ? Color.warning : .primary).bold()
                                        }
                                        if !step.summary.isEmpty {
                                            CodeText(bodyText: step.summary)
                                        }
                                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 5)
                                }
                            } label: {
                                Label(activity(steps), systemImage: "terminal")
                            }.font(.subheadline).foregroundStyle(Color.pond(0x596662, 0xb9c5be)).disclosureGroupStyle(DetailDisclosure(indent: 25))
                        }
                    }
                    if !earlier, let problem { Text(problem) }
                    if loading && !earlier && !latest && !refreshing {
                        ProgressView()
                    } else if next != nil {
                        Button(!earlier && problem != nil ? "Try again" : "Read more") {
                            earlier = false
                            request += 1
                        }.disabled(loading)
                    } else if !loading {
                        if problem != nil && !earlier {
                            Button("Try again") { Task { await refresh() } }
                        } else {
                            if turns.isEmpty { Text("No messages") }
                            Button("Check for new messages") {
                                latest = true
                                request += 1
                            }
                        }
                    }
                    Color.clear.frame(height: 56).id("end")

                }.scrollTargetLayout().frame(maxWidth: 650).padding(20).padding(.trailing, width == .regular ? 38 : 0).frame(maxWidth: .infinity)
            }
            .background(Color.shore)
            .scrollBounceBehavior(.always, axes: .vertical)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentOffset.y + geometry.contentInsets.top <= -80
            } action: { _, ready in pulled = ready }
            .onScrollPhaseChange { old, phase in
                moving = phase != .idle
                if old == .interacting && pulled && !loading {
                    Task { await refresh() }
                }
            }
            .overlay(alignment: .top) {
                if pulled && !loading { ProgressView().padding() }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if refreshing {
                    ProgressView().frame(maxWidth: .infinity).padding(.vertical, 8).background(Color.shore)
                }
            }
            .accessibilityAction(named: "Refresh") { Task { await refresh() } }
            .onScrollGeometryChange(for: Bool.self) { geometry in
                titleHeight > 0 && geometry.contentOffset.y + geometry.contentInsets.top >= 20 + titleHeight
            } action: { _, hidden in scrolled = hidden }
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height - geometry.visibleRect.maxY < geometry.containerSize.height * 0.5
            } action: { _, near in atEnd = near }
            .scrollPosition($position)
            .overlay(alignment: .bottomTrailing) {
                if loading && latest { ProgressView().padding(20).padding(.bottom, tabBarHeight) }
                else if !moving && !loading && !turns.isEmpty && (next == nil ? !atEnd : canJump) {
                    Button {
                        if next != nil {
                            latest = true
                            request += 1
                        } else {
                            withAnimation(reduce ? nil : .easeOut(duration: 0.2)) { position.scrollTo(edge: .bottom) }
                        }
                    } label: {
                        Image(systemName: "arrow.down.to.line").frame(width: 44, height: 44)
                            .background(.regularMaterial, in: Circle())
                            .overlay(Circle().stroke(Color.secondary.opacity(0.25)))
                            .shadow(color: .black.opacity(0.14), radius: 4, y: 2)
                    }.accessibilityLabel("Jump to latest").padding(12).padding(.bottom, tabBarHeight)
                }
            }
            .alert("Couldn't load the latest messages", isPresented: Binding(
                get: { jumpError != nil }, set: { if !$0 { jumpError = nil } }
            )) {
                Button("Close", role: .cancel) {}
            } message: {
                Text(jumpError ?? "")
            }
            .onChange(of: phase) { _, phase in
                if phase == .active { Task { await refresh() } }
            }
            .task(id: request) {
                guard request != completed else { return }
                let existing = earlier && !latest ? turns.count : 0
                await load()
                guard !Task.isCancelled else { return }
                completed = request
                if latest, let problem {
                    jumpError = problem
                    self.problem = nil
                } else if problem == nil, existing > 0, existing <= turns.count {
                    let boundary = turns[turns.count - existing].id
                    await Task.yield()
                    position.scrollTo(id: boundary, anchor: .top)
                } else if latest {
                    await Task.yield()
                    position.scrollTo(edge: .bottom)
                }
                latest = false
            }
        }
        .toolbar(width == .compact ? .hidden : .visible, for: .tabBar)
        .navigationTitle(scrolled || width == .regular ? session.name : "")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func gap(before message: Conversation.Message, after previous: Turn?) -> CGFloat {
        guard let previous else { return 6 }
        if message.speaker == "user" { return 22 }
        if case .steps = previous { return 0 }
        return 9
    }

    private func activity(_ steps: [Conversation.Step]) -> String {
        let names: [String: (String, String)] = [
            "bash": ("Ran", "command"), "exec_command": ("Ran", "command"),
            "read": ("Read", "file"), "edit": ("Edited", "file"), "write": ("Wrote", "file"),
            "agent": ("Asked", "agent"), "grep": ("Ran", "search"), "glob": ("Ran", "search")
        ]
        var labels: [String] = []
        for group in Dictionary(grouping: steps, by: { $0.name.lowercased() }).sorted(by: { ($0.value.first?.ordinal ?? 0) < ($1.value.first?.ordinal ?? 0) }) {
            guard labels.count < 3, !group.value.contains(where: \.failed) else {
                return steps.count == 1 ? "Used 1 tool" : "Used \(steps.count) tools"
            }
            guard let (verb, noun) = names[group.key] else {
                let name = (group.key.components(separatedBy: "__").last ?? "")
                    .replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
                if name.isEmpty || name.count > 36 { return steps.count == 1 ? "Used 1 tool" : "Used \(steps.count) tools" }
                labels.append((labels.isEmpty ? "Used " : "used ") + name + (group.value.count > 1 ? " × \(group.value.count)" : ""))
                continue
            }
            let suffix = group.value.count == 1 ? "" : noun == "search" ? "es" : "s"
            labels.append("\(labels.isEmpty ? verb : verb.lowercased()) \(group.value.count) \(noun)\(suffix)")
        }
        return labels.joined(separator: ", ")
    }

    private func messageBody(_ message: Conversation.Message) -> some View {
        let user = message.speaker == "user"
        return VStack(alignment: .leading, spacing: 9) {
            if user {
                let from = message.senderTool.map(agentName) ?? message.sender
                Text(from.map { "From " + $0 } ?? "You").font(.subheadline.bold()).foregroundStyle(Color.reeds)
            }
            if let blocks = message.blocks, !blocks.isEmpty {
                ForEach(blocks.indices, id: \.self) { index in
                    RichBlock(block: blocks[index])
                }
            } else {
                MessageText(text: message.text)
            }
            if message.truncated { Text("Message shortened").font(.caption).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(user ? 16 : 0)
        .background(user ? Color.pond(0xe8f4ee, 0x18332b) : .clear, in: RoundedRectangle(cornerRadius: 18))
    }

    private func refresh() async {
        guard !loading else { return }
        refreshing = true
        defer { refreshing = false }
        earlier = false
        refreshError = nil
        let start = turns.last?.id ?? 0
        await load(refreshFrom: start)
    }

    private func load(refreshFrom: Int? = nil) async {
        guard refreshFrom != nil || latest || previous != nil || next != nil else { return }
        guard UUID(uuidString: session.id) != nil else { problem = HubError.missing.rawValue; return }
        loading = true
        problem = nil
        defer { loading = false }
        do {
            let backwards = refreshFrom == nil && (latest || earlier)
            var cursor = refreshFrom ?? (latest ? nil : (backwards ? previous : next))
            repeat {
                try Task.checkCancellation()
                let value = cursor.map(String.init) ?? "latest"
                let path = backwards ? "ending/" + value : value
                let page = try await hub.read("/sessions/\(session.id)/\(path)", as: Conversation.self)
                try Task.checkCancellation()
                let following = backwards ? page.previous : page.next
                if let following, let cursor, backwards ? following >= cursor : following <= cursor {
                    throw HubError.connection
                }
                cursor = following
                let additions = page.messages.map(Turn.message) + (page.steps ?? []).map { Turn.steps([$0]) }
                if additions.isEmpty && following != nil { continue }
                var section: [Turn] = []
                for turn in additions.sorted(by: { $0.id < $1.id }) {
                    if case .steps(let new) = turn, case .steps(let old) = section.last {
                        section[section.count - 1] = .steps(old + new)
                    } else {
                        section.append(turn)
                    }
                }
                if refreshFrom != nil {
                    turns = joined(Array(turns.dropLast()), section)
                    next = page.next
                    canJump = page.canJump == true
                    break
                }
                if latest {
                    turns = section
                    refreshError = nil
                } else if backwards {
                    turns = joined(section, turns)
                } else {
                    turns = joined(turns, section)
                }
                canJump = page.canJump == true
                if latest || !backwards { next = page.next }
                if backwards { previous = page.previous }
                break
            } while cursor != nil
        } catch {
            if Task.isCancelled {
                if turns.isEmpty { problem = "Loading stopped." }
            } else if refreshFrom != nil && !turns.isEmpty {
                refreshError = error.localizedDescription
            } else { problem = error.localizedDescription }
        }
    }
}

private struct DetailDisclosure: DisclosureGroupStyle {
    let indent: CGFloat
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Button {
                configuration.isExpanded.toggle()
            } label: {
                HStack {
                    configuration.label
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.secondary.opacity(0.6))
                        .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityValue(configuration.isExpanded ? "Expanded" : "Collapsed")
            if configuration.isExpanded { configuration.content.padding(.leading, indent) }
        }.clipped()
    }
}

struct CodeText: View {
    let bodyText: String
    @State private var more = false
    var body: some View {
        ScrollView(.horizontal) {
            Text(bodyText.trimmingCharacters(in: .newlines)).font(.system(.subheadline, design: .monospaced))
                .fixedSize().textSelection(.enabled).padding(12)
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxX < geometry.contentSize.width - 1
        } action: { _, value in more = value }
        .mask(LinearGradient(stops: [.init(color: .black, location: 0.87), .init(color: more ? .clear : .black, location: 1)], startPoint: .leading, endPoint: .trailing))
        .background(Color.pond(0xe4eae7, 0x24302b), in: RoundedRectangle(cornerRadius: 12))
    }
}

private struct MessageText: View {
    let text: String

    var body: some View {
        let parts = text.components(separatedBy: "```")
        ForEach(parts.indices, id: \.self) { index in
            if index.isMultiple(of: 2) {
                let body = parts[index].trimmingCharacters(in: .whitespacesAndNewlines)
                if !body.isEmpty {
                    Text(inline(body)).lineSpacing(4).textSelection(.enabled)
                }
            } else {
                let block = parts[index].split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
                CodeText(bodyText: String(block.last ?? ""))
            }
        }
    }

    private func inline(_ text: String) -> AttributedString {
        var result = AttributedString()
        var start = text.startIndex
        for match in text.matches(of: #/`([^`\n]+)`|\*\*([^*\n]+)\*\*/#) {
            result += AttributedString(text[start..<match.range.lowerBound])
            var span = AttributedString(match.1 ?? match.2 ?? match.0)
            span.inlinePresentationIntent = match.1 == nil ? .stronglyEmphasized : .code
            if match.1 != nil { span.backgroundColor = Color.pond(0xe0eeee, 0x274344) }
            result += span
            start = match.range.upperBound
        }
        return result + AttributedString(text[start...])
    }
}

private struct MarkdownDetail: View {
    let text: String?
    let blocks: [Conversation.Block]?
    var body: some View {
        if let blocks, !blocks.isEmpty {
            ForEach(blocks.indices, id: \.self) { RichBlock(block: blocks[$0]) }
        } else if let text { Text(text).textSelection(.enabled) }
    }
}

struct ProjectScreen: View {
    let hub: Hub
    let project: Projects.Project
    @Environment(\.scenePhase) private var phase
    @State private var page = PageLoad<Issues>()

    var body: some View {
        List {
            if let problem = page.problem {
                Text(problem)
                Button("Try again") { Task { await load() } }
            }
            if let issues = page.value {
                if issues.problems.isEmpty {
                    Text("No open problems").listRowBackground(Color.card)
                } else {
                    Section("Open problems") {
                        ForEach(issues.problems) { issue in
                            DisclosureGroup {
                                VStack(alignment: .leading, spacing: 9) {
                                    MarkdownDetail(text: issue.description, blocks: issue.descriptionBlocks)
                                    if issue.workaround != nil {
                                        Text("Workaround").font(.headline).padding(.top, 4)
                                        MarkdownDetail(text: issue.workaround, blocks: issue.workaroundBlocks)
                                    }
                                }.padding(.vertical, 6)
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(issue.title).foregroundStyle(.primary)
                                    let count = issue.reports == 1 ? "1 report" : "\(issue.reports) reports"
                                    let date = instant(issue.reportedAt).map { Calendar.current.isDateInYesterday($0) ? "Last seen yesterday" : "Last seen " + $0.formatted(.relative(presentation: .numeric)) }
                                    Text([count, date].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                                }
                            }.disclosureGroupStyle(DetailDisclosure(indent: 0))
                        }
                        if issues.more > 0 { Text("\(issues.more) more in the dashboard") }
                    }.listRowBackground(Color.card)
                }
                if let links = issues.links, !links.isEmpty {
                    Section("Links") {
                        ForEach(links) { link in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(link.label)
                                Text(link.detail).font(.subheadline).foregroundStyle(.secondary)
                            }.textSelection(.enabled)
                        }
                    }
                }
            } else if page.problem == nil {
                ProgressView()
            }
        }
        .scrollContentBackground(.hidden).background(Color.shore)
        .navigationTitle(project.name).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 8) {
                    ProjectGlyph(icon: project.icon, color: .reeds)
                    Text(project.name).font(.headline).lineLimit(1)
                }
            }
        }
        .onChange(of: phase, initial: true) { _, phase in
            if phase == .active { Task { await load() } }
        }
        .refreshable { await load() }
    }

    private func load() async {
        await page.load {
            guard UUID(uuidString: project.id) != nil else { throw HubError.missing }
            return try await hub.read("/projects/\(project.id)", as: Issues.self)
        }
    }
}
