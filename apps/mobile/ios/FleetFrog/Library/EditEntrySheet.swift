import SwiftUI

struct EditEntrySheet: View {
    @State private var original: LibraryEntry
    @State private var name: String
    @State private var description: String
    @State private var otherName: String?
    @State private var otherDescription: String?
    @State private var problem: Problem?
    @State private var unanswered: LibraryEdit?
    @State private var saving = false
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.dismiss) private var dismiss

    private struct Problem: Equatable {
        enum Place { case name, description, whole }

        let text: String
        var place = Place.whole
    }

    init(entry: LibraryEntry) {
        _original = State(initialValue: entry)
        _name = State(initialValue: entry.name)
        _description = State(initialValue: entry.description ?? "")
    }

    private var newName: String {
        original.isProjectFolder || name == original.name ? original.name : name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var newDescription: String? {
        if description == original.description ?? "" { return original.description }
        let text = description.trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }

    private var edit: LibraryEdit { LibraryEdit(entry: original, action: .details(name: newName, description: newDescription)) }

    var body: some View {
        NavigationStack {
            Form {
                if !original.isProjectFolder {
                    Section {
                        TextField("Name", text: $name).submitLabel(.done).autocorrectionDisabled().listRowBackground(Color.card)
                    } header: {
                        Text("Name")
                    } footer: {
                        problem(at: .name)
                        if let otherName {
                            OtherValue(text: "The name is now \"\(otherName)\".", button: "Use this name") {
                                name = otherName
                                self.otherName = nil
                            }
                        }
                    }
                }
                Section {
                    TextField("Description", text: $description, prompt: Text(""), axis: .vertical).lineLimit(3...8).listRowBackground(Color.card)
                } header: {
                    Text("Description")
                } footer: {
                    problem(at: .description)
                    if let otherDescription {
                        OtherValue(text: otherDescription.isEmpty ? "The description has been removed." : "The description is now \"\(otherDescription)\".",
                                   button: otherDescription.isEmpty ? "Leave it empty" : "Use this description") {
                            description = otherDescription
                            self.otherDescription = nil
                        }
                    }
                }
                if problem?.place == .whole { problem(at: .whole).listRowBackground(Color.clear) }
            }
            .disabled(saving)
            .scrollContentBackground(.hidden).background(Color.shore)
            .onChange(of: name) { problem = nil }
            .onChange(of: description) { problem = nil }
            .onChange(of: problem) { if let problem { AccessibilityNotification.Announcement(problem.text).post() } }
            .navigationTitle(original.folder == nil ? "Edit file" : "Edit folder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("Save") { Task { await save() } } }
                }
            }
        }
        .presentationDetents([.medium, .large]).presentationBackground(Color.shore)
        .interactiveDismissDisabled(saving || !edit.steps.isEmpty)
        .onDisappear { edits.forgetLost() }
    }

    private func save() async {
        problem = nil
        saving = true
        defer { saving = false }
        guard await settle() else { return }
        let edit = edit
        guard !edit.steps.isEmpty else { return dismiss() }
        problem = mistake
        guard problem == nil else { return }
        switch await edits.perform(edit) {
        case .done: dismiss()
        case .sharing(let question): problem = Problem(text: question.message)
        case .failed(let notice):
            unanswered = edit
            problem = Problem(text: notice.text)
        case .refused(let refusal) where refusal.reason == "ChangedSince":
            guard let latest = await edits.latest(original, refusal) else {
                problem = Problem(text: refusal.message())
                return
            }
            show(latest)
        case .refused(let refusal): problem = Problem(text: refusal.message(), place: refusal.reason == "NameTaken" ? .name : .whole)
        }
    }

    private func settle() async -> Bool {
        guard let sent = unanswered, sent != edit else { return true }
        guard let latest = await edits.latest(original) else {
            problem = Problem(text: LibraryEdits.unreachable)
            return false
        }
        unanswered = nil
        let after = sent.applied(to: original)
        if [original.name, after?.name].contains(latest.name) && [original.description, after?.description].contains(latest.description) {
            original = latest
            return true
        }
        show(latest)
        return false
    }

    private func show(_ latest: LibraryEntry) {
        let keepsName = newName != original.name, keepsDescription = newDescription != original.description
        if latest.name != original.name { if keepsName { otherName = latest.name } else { name = latest.name } }
        if latest.description != original.description {
            if keepsDescription { otherDescription = latest.description ?? "" } else { description = latest.description ?? "" }
        }
        original = latest
    }

    private var mistake: Problem? {
        if newName != original.name {
            if newName.isEmpty { return Problem(text: "Enter a name.", place: .name) }
            if [".", ".."].contains(newName) || newName.contains(where: { "/\\".contains($0) || $0.isNewline }) {
                return Problem(text: "Enter a name without slashes or line breaks.", place: .name)
            }
            if newName.utf16.count > 255 { return Problem(text: "Enter a name of up to 255 characters.", place: .name) }
        }
        if newDescription != original.description, (newDescription ?? "").utf16.count > 500 {
            return Problem(text: "Enter a description of up to 500 characters.", place: .description)
        }
        return nil
    }

    @ViewBuilder private func problem(at place: Problem.Place) -> some View {
        if let problem, problem.place == place {
            Label(problem.text, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(.red)
        }
    }
}

private struct OtherValue: View {
    let text: String
    let button: String
    let use: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(text).foregroundStyle(Color.ink)
            Button(action: use) { Text(button).bold().frame(minHeight: 44, alignment: .top).contentShape(Rectangle()) }
        }
        .font(.subheadline)
        .padding(.top, 4)
        .onChange(of: text, initial: true) { AccessibilityNotification.Announcement(text).post() }
    }
}
