import ImageIO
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

    fileprivate var picture: String? {
        if let previewUrl { return previewUrl }
        guard let contents, let lead = contents.lead, !contents.missing, lead.size <= 2_000_000,
              ["image/png", "image/jpeg", "image/webp", "image/gif"].contains(lead.mediaType) else { return nil }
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

    var body: some View {
        HStack(spacing: 12) {
            if !size.isAccessibilitySize { LibraryIcon(hub: hub, entry: entry) }
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(title ?? entry.name).font(.headline).foregroundStyle(Color.ink).lineLimit(2)
                    if entry.pinned && title == nil {
                        Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Pinned")
                    }
                    if title == nil && offline.holds(entry.id) {
                        Image(systemName: "arrow.down.circle.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Saved offline")
                    }
                }
                let parts = detail.compactMap { $0 }.filter { !$0.isEmpty }
                if !parts.isEmpty {
                    Text(parts.joined(separator: "\u{A0}· ")).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
            }
        }
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
    }
}

private struct LibraryIcon: View {
    let hub: Hub
    let entry: LibraryEntry
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?

    var body: some View {
        let size = width == .compact ? LibraryIconSize.phone : LibraryIconSize.tablet
        let shape = RoundedRectangle(cornerRadius: 8)
        ZStack {
            if let image {
                Color.clear.overlay { Image(uiImage: image).resizable().scaledToFill() }
            } else {
                Image(systemName: entry.symbol).font(.system(size: size.height * 0.5))
                    .foregroundStyle(entry.opensAsFolder ? Color.linkBlue : Color.reeds)
            }
        }
        .frame(width: size.width, height: size.height)
        .background(entry.opensAsFolder ? .clear : Color.pond(0xe4eae7, 0x24302b))
        .clipShape(shape)
        .overlay { if image != nil { shape.strokeBorder(Color.primary.opacity(0.1)) } }
        .accessibilityHidden(true)
        .task(id: entry.picture) {
            guard let picture = entry.picture else { image = nil; return }
            image = await LibraryPictures.load(picture, hub: hub, width: LibraryIconSize.tablet.width * scale * 1.5)
        }
    }
}

@MainActor
enum LibraryPictures {
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 300
        return cache
    }()

    static func clear() { cache.removeAllObjects() }

    static func load(_ address: String, hub: Hub, width: CGFloat) async -> UIImage? {
        let key = (hub.origin + "\n" + hub.token + "\n" + address) as NSString
        if let known = cache.object(forKey: key) { return known }
        guard let data = try? await hub.libraryData(address), let image = await shrink(data, width: width) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }

    nonisolated private static func shrink(_ data: Data, width: CGFloat) async -> UIImage? {
        CGImageSourceCreateWithData(data as CFData, nil).flatMap { smallerPicture($0, longest: width) }
    }
}

func smallerPicture(_ source: CGImageSource, longest: CGFloat) -> UIImage? {
    let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                   kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: longest] as CFDictionary
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options).map { UIImage(cgImage: $0) }
}
