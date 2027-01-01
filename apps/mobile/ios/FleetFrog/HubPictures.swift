import ImageIO
import SwiftUI

@MainActor
enum HubPictures {
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 300
        return cache
    }()

    static func clear() { cache.removeAllObjects() }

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

    static func full(_ address: String, hub: Hub, longest: CGFloat) async -> UIImage? {
        guard let data = try? await hub.picture(address) else { return nil }
        return await shrink(data, longest: longest)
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
