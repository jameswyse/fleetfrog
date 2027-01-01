import SwiftUI

enum LibraryIconSize {
    static let phone = CGSize(width: 50, height: 36)
    static let tablet = CGSize(width: 65, height: 46)
}

extension LibraryEntry {
    var kindName: String {
        if let folder, opensAsFolder { return folder.files == 1 ? "1 file" : "\(folder.files) files" }
        switch contents?.kind {
        case "document": return "Document"
        case "tasks": return "Task list"
        case "image": return "Image"
        case "gallery": return "Gallery"
        case "video": return "Video"
        case "model": return "3D model"
        case "website": return "Website"
        default: return "File"
        }
    }

    var symbol: String {
        if opensAsFolder { return "folder" }
        switch contents?.kind {
        case "document": return "doc.text"
        case "tasks": return "checklist"
        case "image": return "photo"
        case "gallery": return "photo.on.rectangle"
        case "video": return "film"
        case "model": return "cube"
        case "website": return "macwindow"
        default: return "doc"
        }
    }

    var changed: String? { instant(changedAt)?.formatted(.relative(presentation: .numeric)) }

    var picture: String? {
        if let previewUrl { return previewUrl }
        guard let lead = contents?.lead, lead.size <= 2_000_000,
              ["image/png", "image/jpeg", "image/webp", "image/gif"].contains(lead.mediaType) else { return nil }
        return leadAddress
    }

    var opening: String? {
        guard let lead = contents?.lead, lead.size <= 200_000, lead.mediaType == "text/markdown" else { return nil }
        return leadAddress
    }

    private var leadAddress: String? {
        guard let contents, let lead = contents.lead, !contents.missing else { return nil }
        let path = lead.path.split(separator: "/").compactMap { $0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) }
        return "/mobile/v1/library/items/\(id)/\(contents.version)/contents/" + path.joined(separator: "/")
    }
}

struct LibraryRow: View {
    let hub: Hub
    let entry: LibraryEntry
    var title: String?
    let detail: [String?]
    @Environment(\.dynamicTypeSize) private var size
    @Environment(OfflineLibrary.self) private var offline
    @Environment(\.rowHeight) private var height

    var body: some View {
        let compact = height == .compact
        let lines = compact && !size.isAccessibilitySize ? 1 : 2
        HStack(spacing: 12) {
            if !size.isAccessibilitySize { LibraryIcon(hub: hub, entry: entry, scale: compact ? 0.72 : 1) }
            VStack(alignment: .leading, spacing: compact ? 1 : 3) {
                HStack(spacing: 6) {
                    Text(title ?? entry.name).font(height.title).foregroundStyle(Color.ink).lineLimit(lines)
                    if entry.pinned && title == nil {
                        Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Pinned")
                    }
                    if title == nil && offline.holds(entry.id) {
                        Image(systemName: "arrow.down.circle.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Saved offline")
                    }
                }
                let parts = detail.compactMap { $0 }.filter { !$0.isEmpty }
                if !parts.isEmpty {
                    Text(parts.joined(separator: "\u{A0}· ")).font(height.detail).foregroundStyle(.secondary).lineLimit(lines)
                }
            }
        }
        .padding(.vertical, compact ? 0 : 3)
        .accessibilityElement(children: .combine)
    }
}

private struct LibraryIcon: View {
    let hub: Hub
    let entry: LibraryEntry
    let scale: CGFloat
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.displayScale) private var pixels
    @State private var preview: UIImage?
    @State private var chosen: UIImage?

    private var longest: CGFloat { LibraryIconSize.tablet.width * pixels * 1.5 }

    var body: some View {
        let full = width == .compact ? LibraryIconSize.phone : LibraryIconSize.tablet
        let size = CGSize(width: full.width * scale, height: full.height * scale)
        let shape = RoundedRectangle(cornerRadius: 8 * scale)
        ZStack {
            if let preview {
                Color.clear.overlay { Image(uiImage: preview).resizable().scaledToFill() }
            } else if let chosen {
                Image(uiImage: chosen).resizable().scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 6)).frame(height: size.height * 0.78)
            } else {
                Group {
                    if let symbol = entry.icon.flatMap(Dashboard.symbol) {
                        Image(uiImage: symbol).renderingMode(.template).resizable().scaledToFit().frame(height: size.height * 0.62)
                    } else {
                        Image(systemName: entry.symbol).font(.system(size: size.height * 0.5))
                    }
                }
                .foregroundStyle(entry.opensAsFolder ? Color.linkBlue : Color.reeds)
            }
        }
        .frame(width: size.width, height: size.height)
        .background(entry.opensAsFolder ? .clear : Color.pond(0xe4eae7, 0x24302b))
        .clipShape(shape)
        .overlay { if preview != nil { shape.strokeBorder(Color.primary.opacity(0.1)) } }
        .accessibilityHidden(true)
        .task(id: entry.picture) { preview = await HubPictures.load(entry.picture, hub: hub, longest: longest) }
        .task(id: entry.iconUrl) {
            let saved = await OfflineStore.shared.icon(of: entry, hub.signIn)
            chosen = await HubPictures.load(entry.iconUrl, hub: hub, longest: longest, saved: saved)
        }
    }
}
