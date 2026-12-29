import SwiftUI

struct SessionScreen: View {
    let hub: Hub
    let session: Recent.Session

    private func formatted(_ text: String) -> AttributedString {
        var message = AttributedString()
        var start = text.startIndex
        for match in text.matches(of: #/```[\s\S]*?(?:```|$)|`([^`\n]+)`/#) {
            message += AttributedString(text[start..<match.range.lowerBound])
            var code = AttributedString(match.1 ?? match.0)
            code.inlinePresentationIntent = .code
            message += code
            start = match.range.upperBound
        }
        return message + AttributedString(text[start...])
    }

    @State private var messages: [Conversation.Message] = []
    @State private var next: Int? = 0
    @State private var loading = false
    @State private var problem: String?
    @State private var request = 0

    var body: some View {
        List {
            Section {
                Text(session.name).font(.headline)
                Text(agentName(session.tool) + " · " + session.machine).foregroundStyle(.secondary)
            }
            ForEach(messages) { message in
                Section(message.speaker == "user" ? "You" : agentName(session.tool)) {
                    Text(formatted(message.text)).textSelection(.enabled)
                    if message.truncated { Text("Message shortened").foregroundStyle(.secondary) }
                }
            }
            if let problem { Text(problem) }
            if loading {
                ProgressView()
            } else if next != nil {
                Button(problem == nil ? "Read more" : "Try again") { request += 1 }
            } else if messages.isEmpty {
                Text("No messages")
            }
        }
        .navigationTitle("Conversation")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: request) {
            guard UUID(uuidString: session.id) != nil else { return }
            loading = true
            problem = nil
            defer { loading = false }
            do {
                while let from = next {
                    try Task.checkCancellation()
                    let page = try await hub.read("/sessions/\(session.id)/\(from)", as: Conversation.self)
                    guard page.next.map({ $0 > from }) ?? true else { throw HubError.connection }
                    messages.append(contentsOf: page.messages)
                    next = page.next
                    if !page.messages.isEmpty { break }
                }
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
        }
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
