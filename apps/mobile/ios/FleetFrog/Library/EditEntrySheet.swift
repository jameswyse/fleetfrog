import SwiftUI

struct EditEntrySheet: View {
    @State private var original: LibraryEntry
    @State private var name: String
    @State private var description: String
    @State private var otherName: String?
    @State private var otherDescription: String?
    @State private var problem: String?
    @State private var saving = false
    @Environment(LibraryEdits.self) private var edits
    @Environment(\.dismiss) private var dismiss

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
                    if let otherDescription {
                        OtherValue(text: otherDescription.isEmpty ? "The description has been removed." : "The description is now \"\(otherDescription)\".",
                                   button: otherDescription.isEmpty ? "Leave it empty" : "Use this description") {
                            description = otherDescription
                            self.otherDescription = nil
                        }
                    }
                }
                if let problem {
                    Label(problem, systemImage: "exclamationmark.circle").foregroundStyle(.red).listRowBackground(Color.clear)
                }
            }
            .disabled(saving)
            .scrollContentBackground(.hidden).background(Color.shore)
            .onChange(of: name) { name = limited(name, to: 255); problem = nil }
            .onChange(of: description) { description = limited(description, to: 500); problem = nil }
            .onChange(of: problem) { if let problem { AccessibilityNotification.Announcement(problem).post() } }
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
        let edit = edit
        guard !edit.steps.isEmpty else { return dismiss() }
        guard isAllowed(newName) else {
            problem = "Enter a name without slashes or line breaks."
            return
        }
        problem = nil
        saving = true
        defer { saving = false }
        switch await edits.perform(edit) {
        case .done: dismiss()
        case .sharing(let question): problem = question.message
        case .failed(let notice): problem = notice.text
        case .refused(let refusal) where refusal.reason == "ChangedSince":
            guard let latest = await edits.latest(original, refusal) else {
                problem = refusal.message()
                return
            }
            show(latest)
        case .refused(let refusal): problem = refusal.message()
        }
    }

    private func show(_ latest: LibraryEntry) {
        let keepsName = newName != original.name, keepsDescription = newDescription != original.description
        if latest.name != original.name { if keepsName { otherName = latest.name } else { name = latest.name } }
        if latest.description != original.description {
            if keepsDescription { otherDescription = latest.description ?? "" } else { description = latest.description ?? "" }
        }
        original = latest
    }

    private func isAllowed(_ name: String) -> Bool {
        !name.isEmpty && ![".", ".."].contains(name) && name.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\").union(.newlines)) == nil
    }

    private func limited(_ text: String, to length: Int) -> String {
        guard text.utf16.count > length else { return text }
        var shorter = text
        while shorter.utf16.count > length { shorter.removeLast() }
        return shorter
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
