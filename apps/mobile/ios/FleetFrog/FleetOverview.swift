import SwiftUI

struct PondPosition: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

struct FleetOverview: View {
    let fleet: Fleet
    let stats, canPause: Bool
    let paused: Bool
    let togglePause: () -> Void
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.accessibilityReduceMotion) private var reduce
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(fleet.online).font(.headline).foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if stats && canPause {
                    Button(paused ? "Resume live" : "Pause live", systemImage: paused ? "play.fill" : "pause.fill", action: togglePause)
                        .buttonStyle(.borderless).font(.subheadline).frame(minHeight: 44)
                }
            }
            .background(alignment: .topTrailing) {
                Color.clear.frame(width: 144, height: 60)
                    .anchorPreference(key: PondPosition.self, value: .bounds) { $0 }
                    .offset(y: -105)
            }
            if stats, let stats = fleet.stats {
                VStack(alignment: .leading, spacing: 8) {
                    let layout = type >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(alignment: .top))
                    layout {
                        figure("Cores", stats.cpuCores, stats.machines)
                        figure("Memory", stats.memoryBytes, stats.machines, base: 1024)
                        figure("Disk", stats.diskBytes, stats.machines, base: 1000)
                    }
                    if stats.machines != fleet.machines.count {
                        Text(stats.machines == 1 ? "Totals for 1 machine" : "Totals for \(stats.machines) machines").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .padding(16)
                .background(Color.card, in: .rect(cornerRadius: 20))
            }
        }
    }

    private func figure(_ label: String, _ reading: Fleet.Capacity, _ count: Int, base: Double? = nil) -> some View {
        let display = capacity(reading.total, base)
        return VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.subheadline).foregroundStyle(Color.ink.opacity(0.82))
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(display.0).font(.title2.bold()).contentTransition(.numericText())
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
                RoundedRectangle(cornerRadius: 14).fill(Color.pond(0xdaf2d8, 0x264831)).padding(3)
            }
        }
    }
}

struct MachineMeters {
    let cpu, ram, disk: Double?

    init(_ machine: Fleet.Machine, reading: MachineSample?) {
        if let reading {
            cpu = reading.cpu
            ram = reading.memory
        } else {
            cpu = machine.cpu
            ram = machine.memory.flatMap { total in total > 0 ? machine.usedMemory.map { $0 / total } : nil }
        }
        disk = machine.disks.first.flatMap { $0.totalBytes > 0 ? $0.share : nil }
    }
}

struct FleetRow: View {
    let hub: Hub
    let machine: Fleet.Machine
    let stats: Bool
    let meters: MachineMeters?
    let zoom: Namespace.ID
    let hidden: Bool
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                MachinePicture(hub: hub, machine: machine)
                    .frame(width: 46, height: 42)
                    .matchedTransitionSource(id: machine.id, in: zoom)
                VStack(alignment: .leading, spacing: 4) {
                    Text(machine.name).font(.headline)
                    if let processor = machine.processor { Text(processor).font(.footnote).foregroundStyle(.secondary) }
                    if machine.outdated { Text("Update available").font(.footnote).foregroundStyle(Color.warning) }
                }
                Spacer(minLength: 0)
                Text(machine.online ? "Online" : "Offline").font(.footnote)
                    .foregroundStyle(machine.online ? Color.group("green") : Color.warning)
            }
            if stats && machine.online, let meters {
                ResourceMeters(cpu: meters.cpu, ram: meters.ram, disk: meters.disk)
            }
        }
        .opacity(hidden ? 0 : 1)
        .animation(reduce || hidden ? nil : .easeIn(duration: 0.14).delay(0.26), value: hidden)
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

struct ResourceMeters: View {
    let cpu, ram, disk: Double?
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 14))
        layout {
            if let cpu { metric("CPU", cpu) }
            if let ram { metric("RAM", ram) }
            if let disk { metric("Disk", disk) }
        }
        .accessibilityElement(children: .combine)
    }

    private func metric(_ label: String, _ share: Double) -> some View {
        VStack(spacing: 5) {
            ViewThatFits(in: .horizontal) {
                HStack { Text(label); Spacer(minLength: 3); percentage(share) }
                VStack { Text(label); percentage(share) }
            }.font(.caption)
            ProgressView(value: min(1, max(0, share)))
                .tint(share >= 0.9 ? Color.warning : Color.pond(0x2a985c, 0x85d693))
                .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity)
    }

    private func percentage(_ share: Double) -> some View {
        Text(share.formatted(.percent.precision(.fractionLength(0)))).monospacedDigit().bold()
    }
}
