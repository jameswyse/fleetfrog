import SwiftUI

struct PeriodRow: View {
    @Binding var range: UsageRange
    @Binding var custom: UsageDays?
    let days: UsageDays
    let loading: Bool
    let chooseDates: () -> Void

    private var choice: Binding<UsageRange?> {
        Binding(get: { custom == nil ? range : nil }, set: { choice in
            guard let choice else { return }
            range = choice
            custom = nil
        })
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { menu.fixedSize(); if loading { ProgressView().controlSize(.small) }; Spacer(); dates.fixedSize() }
            VStack(alignment: .leading, spacing: 0) {
                HStack { menu; if loading { ProgressView().controlSize(.small) } }
                dates
            }.fixedSize(horizontal: false, vertical: true)
        }
    }

    private var menu: some View {
        Menu {
            Picker("Period", selection: choice) {
                ForEach(UsageRange.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
            }.pickerStyle(.inline)
            Button(action: chooseDates) {
                if custom == nil { Text("Custom…") } else { Label("Custom…", systemImage: "checkmark") }
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "calendar")
                Text(custom == nil ? range.title : "Custom").multilineTextAlignment(.leading)
                Image(systemName: "chevron.down").imageScale(.small)
            }
            .font(.body.weight(.medium)).frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Period")
        .accessibilityValue(custom == nil ? range.title : "Custom")
    }

    private var dates: some View {
        Text(UsageDates().span(days)).font(.subheadline).foregroundStyle(.secondary)
    }
}

struct CustomDates: View {
    private static let utc: Calendar = {
        var calendar = Calendar.current
        calendar.timeZone = .gmt
        return calendar
    }()

    let apply: (UsageDays) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var from: Date
    @State private var to: Date
    private let today: Date

    init(days: UsageDays, apply: @escaping (UsageDays) -> Void) {
        self.apply = apply
        today = UsageDays.midnight(UsageDays.day(.now)) ?? .now
        _from = State(initialValue: UsageDays.midnight(days.from) ?? .now)
        _to = State(initialValue: UsageDays.midnight(days.to) ?? .now)
    }

    var body: some View {
        NavigationStack {
            Form {
                DatePicker("From", selection: $from, in: ...to, displayedComponents: .date)
                    .listRowSeparator(.hidden)
                DatePicker("To", selection: $to, in: from...max(from, today), displayedComponents: .date)
                    .listRowSeparator(.hidden)
            }
            .environment(\.timeZone, .gmt).environment(\.calendar, Self.utc)
            .navigationTitle("Custom dates").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        apply(UsageDays(from: UsageDays.day(from, in: .gmt), to: UsageDays.day(to, in: .gmt)))
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium])
    }
}
