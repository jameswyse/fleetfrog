import ImageIO
import SwiftUI

@MainActor
enum HubPictures {
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 300
        return cache
    }()

    private static let previews: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 6
        return cache
    }()

    static func clear() {
        cache.removeAllObjects()
        previews.removeAllObjects()
    }

    static func known(_ address: String, hub: Hub) -> UIImage? { cache.object(forKey: key(address, hub)) }

    static func load(_ address: String?, hub: Hub, longest: CGFloat, saved: Data? = nil) async -> UIImage? {
        guard let address else { return nil }
        if let known = known(address, hub: hub) { return known }
        var data = saved
        if data == nil { data = try? await hub.picture(address) }
        guard let data, let image = await shrink(data, longest: longest) else { return nil }
        cache.setObject(image, forKey: key(address, hub))
        return image
    }

    static func knownPreview(_ address: String, hub: Hub) -> UIImage? {
        previews.object(forKey: key(address, hub)) ?? known(address, hub: hub)
    }

    static func preview(_ address: String, hub: Hub) async -> UIImage? {
        if let known = previews.object(forKey: key(address, hub)) { return known }
        guard let data = try? await hub.picture(address), let image = await shrink(data, longest: 1600) else { return nil }
        previews.setObject(image, forKey: key(address, hub))
        return image
    }

    private static func key(_ address: String, _ hub: Hub) -> NSString {
        (hub.origin + "\n" + hub.token + "\n" + address) as NSString
    }

    nonisolated private static func shrink(_ data: Data, longest: CGFloat) async -> UIImage? {
        CGImageSourceCreateWithData(data as CFData, nil).flatMap { smallerPicture($0, longest: longest) }
    }
}

func smallerPicture(_ source: CGImageSource, longest: CGFloat) -> UIImage? {
    let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                   kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: longest] as CFDictionary
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options).map { UIImage(cgImage: $0) }
}
