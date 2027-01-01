import SwiftUI

struct MarkdownFile: View {
    let blocks: [Conversation.Block]
    let path: String
    let listed: [LibraryFile]
    let files: ItemFiles

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                ForEach(blocks.indices, id: \.self) { index in
                    let block = blocks[index]
                    let pictures = block.spans.filter { $0.style == "image" }
                    if pictures.isEmpty {
                        RichBlock(block: block).padding(.top, block.kind == "heading" && index > 0 ? 10 : 0)
                    } else {
                        ForEach(pictures.indices, id: \.self) { picture in
                            if let link = pictures[picture].href, let file = linkedFile(link, from: path, in: listed), file.viewer == .image {
                                FilePicture(files: files, file: file, label: pictures[picture].text)
                            } else if !pictures[picture].text.isEmpty {
                                Label(pictures[picture].text, systemImage: "photo").foregroundStyle(.secondary)
                            }
                        }
                        let text = block.spans.filter { $0.style != "image" }
                        if !text.allSatisfy({ $0.text.allSatisfy(\.isWhitespace) }) {
                            RichBlock(block: Conversation.Block(kind: block.kind, marker: block.marker, depth: block.depth, spans: text, rows: nil, level: block.level))
                        }
                    }
                }
            }
            .padding(20)
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color.card)
    }
}

struct FilePicture: View {
    let files: ItemFiles
    let file: LibraryFile
    let label: String
    @State private var image: UIImage?
    @State private var failed = false

    private var waits: Bool { file.isLarge && !files.savedOffline }

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit().clipShape(.rect(cornerRadius: 10))
            } else if failed || waits {
                Label(label, systemImage: "photo").foregroundStyle(.secondary)
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 120)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isImage)
        .task {
            guard image == nil, !waits else { return }
            do {
                image = await readPicture(try await files.open(file.path))
                failed = image == nil
            } catch { failed = !Task.isCancelled }
        }
    }
}

nonisolated func readPicture(_ url: URL) async -> UIImage? {
    CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { smallerPicture($0, longest: 4096) }
}
