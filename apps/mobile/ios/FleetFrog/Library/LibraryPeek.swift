import SwiftUI

struct LibraryPeek: View {
    let hub: Hub
    let entry: LibraryEntry
    let fetches: Bool
    @State private var picture: UIImage?
    @State private var blocks: [Conversation.Block]?

    init(hub: Hub, entry: LibraryEntry, fetches: Bool) {
        self.hub = hub
        self.entry = entry
        self.fetches = fetches
        _picture = State(initialValue: entry.picture.flatMap { HubPictures.knownPreview($0, hub: hub) })
    }

    private var shape: CGFloat {
        guard let size = picture?.size, size.height > 0 else { return 4 / 3 }
        return min(max(size.width / size.height, 0.7), 2.4)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if entry.picture != nil {
                if fetches || picture != nil {
                    Color.pond(0xe4eae7, 0x24302b).aspectRatio(shape, contentMode: .fit).overlay {
                        if let picture {
                            Image(uiImage: picture).resizable().scaledToFit()
                        } else {
                            Image(systemName: entry.symbol).font(.system(size: 44)).foregroundStyle(Color.reeds)
                        }
                    }
                }
            } else if fetches, entry.opening != nil, blocks?.isEmpty != true {
                let opening = blocks ?? []
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(opening.indices, id: \.self) { RichBlock(block: opening[$0]) }
                }
                .font(.footnote)
                .padding(16)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .frame(height: 260, alignment: .top)
                .clipped()
                .mask(LinearGradient(stops: [.init(color: .black, location: 0.8), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
                .overlay { if blocks == nil { ProgressView() } }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.name).font(.headline).foregroundStyle(Color.ink).lineLimit(2)
                Text([entry.kindName, entry.changed].compactMap { $0 }.joined(separator: "\u{A0}· "))
                    .font(.subheadline).foregroundStyle(.secondary)
                if let description = entry.description, !description.isEmpty {
                    Text(description).font(.subheadline).foregroundStyle(.secondary).lineLimit(3).padding(.top, 3)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(width: 320)
        .background(Color.card)
        .accessibilityElement(children: .combine)
        .task {
            guard fetches else { return }
            if let address = entry.picture {
                if let sharper = await HubPictures.preview(address, hub: hub) { picture = sharper }
            } else if let address = entry.opening {
                let text = (try? await hub.picture(address)).flatMap(readableText) ?? ""
                blocks = Array(MarkdownBlocks.read(String(text.prefix(6000))).prefix(12))
            }
        }
    }
}
