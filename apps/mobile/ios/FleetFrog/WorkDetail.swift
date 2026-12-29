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

struct SessionScreen: View {
    let hub: Hub
    let session: Recent.Session
    @State private var turns: [Turn] = []
    @State private var next: Int? = 0
    @State private var loading = false
    @State private var problem: String?
    @State private var request = 0
    @State private var latest = false
    @State private var atEnd = false
    @Environment(\.horizontalSizeClass) private var width
    @State private var scrolled = false
    @State private var moving = false
    @State private var position = ScrollPosition(edge: .top)
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        Group {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 7) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(session.name).font(.title2.bold()).onScrollVisibilityChange { scrolled = !$0 }
                        HStack {
                            AgentMark(tool: session.tool)
                            Text(agentName(session.tool) + " · " + session.machine)
                                .foregroundStyle(.secondary).font(.subheadline)
                        }
                    }.accessibilityElement(children: .combine)
                    ForEach(turns) { turn in
                        switch turn {
                        case .message(let message):
                            messageBody(message)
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
                            }.font(.subheadline).foregroundStyle(Color.pond(0x596662, 0xb9c5be)).disclosureGroupStyle(ToolStyle())
                        }
                    }
                    if let problem { Text(problem) }
                    if loading {
                        ProgressView()
                    } else if next != nil {
                        Button(problem == nil ? "Read more" : "Try again") { request += 1 }
                    } else if turns.isEmpty {
                        Text("No messages")
                    }
                    Color.clear.frame(height: 1).id("end")

                }.frame(maxWidth: 680).padding(20)
            }
            .background(Color.shore)
            .onScrollPhaseChange { _, phase in moving = phase != .idle }
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentSize.height - geometry.visibleRect.maxY < geometry.containerSize.height * 0.5
            } action: { _, near in atEnd = near }
            .scrollPosition($position)
            .overlay(alignment: .bottomTrailing) {
                if loading && latest { ProgressView().padding(20) }
                else if !moving && !loading && !turns.isEmpty && (!atEnd || next != nil) {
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
                    }.accessibilityLabel("Jump to latest").padding(12)
                }
            }
            .task(id: request) {
                await load()
                if latest && problem == nil {
                    await Task.yield()
                    position.scrollTo(edge: .bottom)
                }
                latest = false
            }
        }
        .toolbar(width == .compact ? .hidden : .visible, for: .tabBar)
        .navigationTitle(scrolled ? session.name : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ShareLink(item: session.name) }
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
            if user { Text("You").font(.subheadline.bold()).foregroundStyle(Color.reeds) }
            MessageText(text: message.text)
            if message.truncated { Text("Message shortened").font(.caption).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(user ? 16 : 0)
        .background(user ? Color.pond(0xe8f4ee, 0x18332b) : .clear, in: RoundedRectangle(cornerRadius: 18))
    }

    private func load() async {
        guard UUID(uuidString: session.id) != nil else { return }
        loading = true
        problem = nil
        defer { loading = false }
        do {
            while let from = next {
                try Task.checkCancellation()
                let page = try await hub.read("/sessions/\(session.id)/\(from)", as: Conversation.self)
                try Task.checkCancellation()
                guard page.next.map({ $0 > from }) ?? true else { throw HubError.connection }
                let additions = page.messages.map(Turn.message) + (page.steps ?? []).map { Turn.steps([$0]) }
                for turn in additions.sorted(by: { $0.id < $1.id }) {
                    if case .steps(let new) = turn, case .steps(let old) = turns.last {
                        turns[turns.count - 1] = .steps(old + new)
                    } else {
                        turns.append(turn)
                    }
                }
                next = page.next
                if !latest && !additions.isEmpty { break }
            }
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription }
        }
    }
}

private struct ToolStyle: DisclosureGroupStyle {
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
            if configuration.isExpanded { configuration.content.padding(.leading, 25) }
        }.clipped()
    }
}

private struct CodeText: View {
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

struct ProjectScreen: View {
    let hub: Hub
    let project: Projects.Project
    @State private var issues: Issues?
    @State private var problem: String?

    var body: some View {
        List {
            if let problem {
                Text(problem)
                Button("Try again") { Task { await load() } }
            } else if let issues {
                LabeledContent("Repos", value: project.repositories.formatted())
                if issues.problems.isEmpty {
                    Text("No open problems")
                } else {
                    Section("Open problems") {
                        ForEach(issues.problems) { issue in
                            DisclosureGroup {
                                if let body = issue.description { Text(body).textSelection(.enabled) }
                                if let workaround = issue.workaround {
                                    Text("Workaround").font(.headline)
                                    Text(workaround).textSelection(.enabled)
                                }
                                Text(issue.reports == 1 ? "1 report" : "\(issue.reports) reports").foregroundStyle(
                                    .secondary)
                            } label: {
                                Text(issue.title).foregroundStyle(.primary)
                            }
                        }
                        if issues.more > 0 { Text("\(issues.more) more in the dashboard") }
                    }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(project.name)
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        guard UUID(uuidString: project.id) != nil else { return }
        do {
            issues = try await hub.read("/projects/\(project.id)", as: Issues.self)
            problem = nil
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription }
        }
    }
}
