import SwiftUI

extension Color {
    static func pond(_ day: UInt32, _ night: UInt32) -> Color {
        Color(uiColor: UIColor { trait in
            let rgb = trait.userInterfaceStyle == .dark ? night : day
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }

    static let water = pond(0xd9ecf0, 0x0f2b33)
    static let shore = pond(0xf4f6f4, 0x111311)
    static let ink = pond(0x1b1c1b, 0xe5e9e5)
    static let linkBlue = pond(0x1f68bc, 0x7eb1f3)
    static let reeds = pond(0x2f5f59, 0x93b0ab)
    static let warning = pond(0x905200, 0xe8b04f)

    static func group(_ color: String?) -> Color {
        switch color {
        case "rose": .pond(0xb62a50, 0xff94ab)
        case "orange": .pond(0xa74710, 0xffa77c)
        case "teal": .pond(0x0f716b, 0x5dd6c5)
        case "pink": .pond(0xa33279, 0xf697cc)
        case "blue": .linkBlue
        case "amber": .warning
        case "violet": .pond(0x7347af, 0xbca1ed)
        case "green": .pond(0x2f7a45, 0x6fcf8a)
        case "red": .pond(0xb3261e, 0xf0857c)
        default: .reeds
        }
    }
}

struct Art: View {
    let name: String
    init(_ name: String) { self.name = name }

    static func image(_ key: String) -> UIImage? {
        guard let path = Bundle.main.path(forResource: key, ofType: "png", inDirectory: "drawable-nodpi") else { return nil }
        return UIImage(contentsOfFile: path)
    }

    var body: some View {
        if let image = Self.image(name) {
            Image(uiImage: image).resizable().scaledToFit().accessibilityHidden(true)
        }
    }
}

struct MachinePicture: View {
    let hub: Hub
    let machine: Fleet.Machine
    @Environment(\.displayScale) private var scale
    @State private var chosen: UIImage?

    var body: some View {
        Group {
            if let address = machine.iconUrl, let image = chosen ?? HubPictures.known(address, hub: hub) {
                Image(uiImage: image).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 8)).padding(3)
            } else if let symbol = machine.icon.flatMap(Dashboard.symbol) {
                Image(uiImage: symbol).renderingMode(.template).resizable().scaledToFit().foregroundStyle(Color.reeds).padding(5)
            } else if let image = machine.picture.flatMap(Dashboard.drawing).flatMap(Art.image) {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Image(systemName: machine.systemSymbol).resizable().scaledToFit().foregroundStyle(Color.reeds)
            }
        }
        .accessibilityHidden(true)
        .task(id: machine.iconUrl) { chosen = await HubPictures.load(machine.iconUrl, hub: hub, longest: 60 * scale) }
    }
}

struct Pond: View {
    var face = "wink"
    var pull: CGFloat = 0
    var refreshing = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var arrived = false

    var body: some View {
        Art(scheme == .dark ? "pond_night" : "pond_day")
            .scaleEffect(x: 1, y: reduce ? 1 : 1 + pull * 0.12)
            .overlay {
                GeometryReader { box in
                    let w = box.size.width, h = box.size.height
                    Ellipse().stroke(Color.pond(0x5aa7c9, 0x4f9cc4), lineWidth: 2.2)
                        .frame(width: w * 0.81, height: h * 0.39)
                        .scaleEffect(arrived ? 1.16 : 0.42)
                        .opacity(arrived || reduce ? 0 : 0.88)
                        .position(x: w * 0.494, y: h * 0.69)
                        .animation(reduce ? nil : .easeOut(duration: 0.48).delay(0.31), value: arrived)
                    if refreshing {
                        Ellipse().stroke(Color.linkBlue, lineWidth: 2)
                            .frame(width: w * 0.76, height: h * 0.34)
                            .position(x: w * 0.494, y: h * 0.69)
                            .phaseAnimator([false, true]) { content, expanded in
                                content.scaleEffect(reduce || expanded ? 1 : 0.75).opacity(reduce || expanded ? 0.65 : 0.15)
                            } animation: { _ in reduce ? nil : .easeInOut(duration: 0.5) }
                    }
                    Art("frog_" + face)
                        .scaleEffect(x: 1, y: reduce ? 1 : 1 - pull * 0.22, anchor: .bottom)
                        .frame(width: w * 0.356)
                        .position(x: w * 0.494, y: h * (arrived || reduce ? 0.397 : 0.52))
                        .animation(reduce ? nil : .spring(duration: 0.42, bounce: 0.2), value: arrived)
                }
            }
            .onAppear { arrived = true }
    }
}

struct ConnectScreen: View {
    @Binding var address: String
    let leaving: Bool
    let busy: Bool
    @Binding var landing: CGRect
    let connect: () -> Void
    @Environment(\.colorScheme) private var scheme
    @FocusState private var typing: Bool

    var body: some View {
        GeometryReader { box in
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 12)
                    Pond().opacity(leaving ? 0 : 1).aspectRatio(320.0 / 136, contentMode: .fit).frame(maxWidth: 520)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if !leaving { landing = $0 } }
                    Group {
                    Art(scheme == .dark ? "wordmark_night" : "wordmark_day")
                        .frame(width: 210, height: 58).padding(.bottom, typing ? 20 : 46)
                        .accessibilityRepresentation { Text("FleetFrog").accessibilityAddTraits(.isHeader) }
                    VStack(spacing: 14) {
                        HStack {
                            Image(systemName: "globe").foregroundStyle(.secondary)
                            TextField("Hub address", text: $address, prompt: Text("hub.example.com").foregroundColor(Color.pond(0x4e6466, 0xb3c9c9)))
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .keyboardType(.URL).textContentType(.URL).submitLabel(.go)
                                .focused($typing).onSubmit(connect)
                        }
                        .padding(17)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
                        .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.reeds.opacity(0.42)).allowsHitTesting(false))
                        Button(action: connect) {
                            if busy { ProgressView().frame(maxWidth: .infinity) }
                            else { Text("Connect").bold().frame(maxWidth: .infinity) }
                        }
                        .buttonStyle(.borderedProminent).controlSize(.extraLarge)
                        .disabled(address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        #if DEBUG && targetEnvironment(simulator)
                        Button("Connect to local demo") {
                            address = "http://127.0.0.1:57420"
                            connect()
                        }.frame(minHeight: 44)
                        #endif
                    }
                    .frame(maxWidth: 420).padding(.horizontal, 24)
                    }.opacity(leaving ? 0 : 1)
                    Spacer(minLength: 20)
                    if !typing { Spacer(minLength: 20) }
                }
                .frame(maxWidth: .infinity, minHeight: box.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(alignment: .bottomLeading) {
            if !typing {
                ZStack {
                    Ellipse().stroke(Color.reeds.opacity(0.14), lineWidth: 1.5).frame(width: 265, height: 68)
                    Ellipse().stroke(Color.reeds.opacity(0.22), lineWidth: 1).frame(width: 205, height: 48)
                    Ellipse().fill(Color.reeds.opacity(0.12)).frame(width: 137, height: 30)
                }.offset(x: -62, y: 5).accessibilityHidden(true)
            }
        }
        .background(PondBackdrop())
    }
}

struct PondBackdrop: View {
    var body: some View {
        LinearGradient(colors: [.shore, .water, .water, .pond(0xb0d8df, 0x0b1e26)],
            startPoint: .top, endPoint: .bottom).ignoresSafeArea()
    }
}
