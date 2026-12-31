import SwiftUI

struct PondPosition: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct FleetOverview: View {
    let fleet: Fleet
    let unavailable: Bool
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.accessibilityReduceMotion) private var reduce
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 0) {
                Text(fleet.online).font(.title3.bold()).foregroundStyle(Color.reeds)
                    .fixedSize(horizontal: false, vertical: true).layoutPriority(1)
                Spacer(minLength: 0)
                Color.clear.aspectRatio(320.0 / 136, contentMode: .fit)
                    .frame(maxWidth: 270)
                    .anchorPreference(key: PondPosition.self, value: .bounds) { $0 }
                    .padding(.trailing, -20)
            }
            .frame(minHeight: 68)
            if let stats = fleet.stats {
                let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(alignment: .top))
                layout {
                    figure("Cores", "cpu", stats.cpuCores, stats.machines)
                    figure("Memory", "memorychip", stats.memoryBytes, stats.machines, base: 1024)
                    figure("Disk", "internaldrive", stats.diskBytes, stats.machines, base: 1000)
                }
                if stats.machines != fleet.machines.count {
                    Text(stats.machines == 1 ? "Totals for 1 machine" : "Totals for \(stats.machines) machines").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.leading, 4)
        .padding(.bottom, 8)
    }

    private func figure(_ label: String, _ symbol: String, _ reading: Fleet.Capacity, _ count: Int, base: Double? = nil) -> some View {
        let display = capacity(reading.total, base)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) { Image(systemName: symbol).accessibilityHidden(true); Text(label) }
                .font(.subheadline).foregroundStyle(Color.ink.opacity(0.82))
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(display.0).font(.title.bold()).contentTransition(.numericText())
                Text(display.1).font(.subheadline.weight(.medium))
            }
            .lineLimit(1).minimumScaleFactor(0.75)
            if reading.machines > 0 && reading.machines < count {
                Text("\(reading.machines) of \(count)").font(.caption).foregroundStyle(.secondary)
            }
        }
        .animation(reduce ? nil : .easeOut(duration: 0.25), value: display.0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func capacity(_ total: Double?, _ base: Double?) -> (String, String) {
        guard var amount = total else { return ("–", "") }
        guard let base else { return (amount.formatted(), "") }
        var label = "MB"
        amount /= base * base
        for unit in ["GB", "TB", "PB"] where amount >= base {
            amount /= base
            label = unit
        }
        return (amount.formatted(.number.precision(.fractionLength(0...(amount >= 100 || label == "GB" ? 0 : 1)))), label)
    }
}

struct SelectionBackground: View {
    let selected: Bool

    var body: some View {
        Color.card.overlay {
            if selected {
                RoundedRectangle(cornerRadius: 14).fill(Color.pond(0xe4effc, 0x1b2a3d)).padding(3)
            }
        }
    }
}

struct FleetRow: View {
    let machine: Fleet.Machine
    let zoom: Namespace.ID
    let hidden: Bool
    let wide: Bool
    @Environment(\.dynamicTypeSize) private var size
    private var largeText: Bool { size > .large }
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        HStack(spacing: 12) {
            MachinePicture(machine: machine)
                .frame(width: 46, height: 42)
                .matchedTransitionSource(id: machine.id, in: zoom)
            VStack(alignment: .leading, spacing: 4) {
                Text(machine.name).font(.body.weight(.medium))
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: wide ? 8 : 11) { metrics }.fixedSize()
                    VStack(alignment: .leading, spacing: 3) { metrics }
                }
                .foregroundStyle(Color.pond(0x525d5a, 0xb5bfbc)).font(.caption)
            }
            .opacity(hidden ? 0 : 1)
            .animation(reduce || hidden ? nil : .easeIn(duration: 0.14).delay(0.26), value: hidden)
            Spacer(minLength: 0)
            if !wide { Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary) }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    @ViewBuilder private var metrics: some View {
        if machine.online {
            if machine.outdated { Text("Update available").foregroundStyle(Color.warning) }
            if let cpu = machine.cpu { metric("CPU", cpu) }
            if let used = machine.usedMemory, let total = machine.memory, total > 0 { metric("RAM", used / total) }
            if let disk = machine.disks.first {
                if disk.share >= 0.9 { metric("Disk", disk.share).foregroundStyle(Color.warning) }
                else { metric("Disk", disk.share) }
            }
        } else { Text("Offline").foregroundStyle(Color.warning) }
    }

    private func metric(_ label: String, _ share: Double) -> some View {
        Text(label + " " + share.formatted(.percent.precision(.fractionLength(0)))).monospacedDigit().frame(width: wide && !largeText ? 60 : nil, alignment: .leading)
    }
}
