import CryptoKit
import ImageIO
import UIKit

/// 聊天时间线里同一个 AI 提供商头像会出现在每一条 assistant 消息上，而消息视图会随
/// SwiftUI 的重新求值反复触发 `.task`。没有缓存时这意味着「一条消息一个 HTTP 请求」，
/// 滚走再滚回来还会重新下载一遍。
///
/// 这里做三件事：
/// 1. 解码后的 `UIImage` 按「服务地址 + 路径 + 目标尺寸」缓存，命中即同步返回；
/// 2. 在途请求按同一个键合并，20 条消息共用一个头像只会真正发 1 个请求；
/// 3. 按展示尺寸降采样，避免把原图全尺寸位图留在内存里。
@MainActor
final class ChatImageLoader {
    static let shared = ChatImageLoader()

    final class LoadedImage: Sendable {
        let image: UIImage
        let originalData: Data?
        let expiresAt: Date?

        init(image: UIImage, originalData: Data?, expiresAt: Date?) {
            self.image = image
            self.originalData = originalData
            self.expiresAt = expiresAt
        }
    }

    /// 头像等小图的展示边长上限，用于降采样。传 `nil` 表示按原图解码。
    typealias PixelSize = CGFloat

    struct IconRequest: Equatable, Sendable {
        enum Kind: TimeInterval {
            case aiProvider = 86_400
            case agentAvatar = 2_592_000
            case branding = 60
        }

        let path: String
        let namespace: String
        let maxPixelSize: PixelSize
        let kind: Kind

        fileprivate var cacheNamespace: String { "icon|\(kind)|\(namespace)" }
    }

    private let cache: NSCache<NSString, LoadedImage> = {
        let cache = NSCache<NSString, LoadedImage>()
        cache.countLimit = 120
        // 位图和原图数据共用约 48MB 的缓存预算。
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    private var inFlight: [String: Task<LoadedImage, Error>] = [:]
    private let iconDiskCache = IconDiskCache()
    /// 缩略图上一次渲染出来的高度。位图会被 `NSCache` 在内存压力下逐出，但一个高度只有
    /// 几个字节，留着就能让「还没加载出来」的占位按同样高度预留空间：图片落地时不再撑开
    /// 内容。撑开如果发生在视口上方，会把用户正在读的位置顶走。
    private var thumbnailHeights: [String: CGFloat] = [:]

    private init() {}

    /// 同步取已解码的图片。命中时视图第一帧就能用真实图片渲染，不必先摆一个高度不同的
    /// 占位、加载完再换。
    func cachedImage(path: String, namespace: String, maxPixelSize: PixelSize?) -> UIImage? {
        cachedResult(for: cacheKey(path: path, namespace: namespace, maxPixelSize: maxPixelSize))?.image
    }

    func cachedIcon(_ request: IconRequest) -> UIImage? {
        cachedImage(path: request.path, namespace: request.cacheNamespace, maxPixelSize: request.maxPixelSize)
    }

    func icon(_ request: IconRequest, loader: @escaping @Sendable () async throws -> Data) async throws -> UIImage {
        try await loadImage(
            path: request.path,
            namespace: request.cacheNamespace,
            maxPixelSize: request.maxPixelSize,
            diskLifetime: request.path.hasPrefix("data:") ? nil : request.kind.rawValue,
            loader: loader
        ).image
    }

    /// 这张缩略图之前渲染过的高度，供占位预留出一致的空间。
    func knownThumbnailHeight(path: String, namespace: String, maxPixelSize: PixelSize?) -> CGFloat? {
        thumbnailHeights[cacheKey(path: path, namespace: namespace, maxPixelSize: maxPixelSize)]
    }

    func rememberThumbnailHeight(
        _ height: CGFloat, path: String, namespace: String, maxPixelSize: PixelSize?
    ) {
        guard height > 0 else { return }
        thumbnailHeights[cacheKey(path: path, namespace: namespace, maxPixelSize: maxPixelSize)] = height
    }

    func image(
        path: String,
        namespace: String,
        maxPixelSize: PixelSize?,
        loader: @escaping @Sendable () async throws -> Data
    ) async throws -> UIImage {
        try await loadImage(path: path, namespace: namespace, maxPixelSize: maxPixelSize, loader: loader).image
    }

    /// 按目标尺寸载入并缓存图片。全尺寸请求也保留原始数据，供查看器直接写入相册。
    func loadImage(
        path: String,
        namespace: String,
        maxPixelSize: PixelSize?,
        diskLifetime: TimeInterval? = nil,
        loader: @escaping @Sendable () async throws -> Data
    ) async throws -> LoadedImage {
        let key = cacheKey(path: path, namespace: namespace, maxPixelSize: maxPixelSize)
        if let cached = cachedResult(for: key) {
            return cached
        }
        if let existing = inFlight[key] {
            return try await existing.value
        }
        // 屏幕缩放只能在主线程读，先取出来交给下面的解码用。
        let scale = max(UITraitCollection.current.displayScale, 1)
        let diskKey = diskLifetime.map { _ in "\(key)|\(scale)" }

        let task = Task<LoadedImage, Error> {
            if let diskKey, let diskLifetime,
               let stored = await iconDiskCache.load(diskKey, lifetime: diskLifetime),
               let image = try? await Self.decode(stored.data, maxPixelSize: maxPixelSize, scale: scale, path: path) {
                return LoadedImage(image: image, originalData: nil, expiresAt: stored.expiresAt)
            }
            let data = try await loader()
            let image = try await Self.decode(data, maxPixelSize: maxPixelSize, scale: scale, path: path)
            let expiresAt = diskLifetime.map { Date().addingTimeInterval($0) }
            if let diskKey { await iconDiskCache.save(image, for: diskKey) }
            return LoadedImage(image: image, originalData: maxPixelSize == nil ? data : nil, expiresAt: expiresAt)
        }
        inFlight[key] = task

        do {
            let result = try await task.value
            inFlight[key] = nil
            let cost = Self.cost(of: result.image) + (result.originalData?.count ?? 0)
            cache.setObject(result, forKey: key as NSString, cost: cost)
            return result
        } catch {
            inFlight[key] = nil
            throw error
        }
    }

    private func cachedResult(for key: String) -> LoadedImage? {
        guard let result = cache.object(forKey: key as NSString) else { return nil }
        if let expiresAt = result.expiresAt, expiresAt <= Date() {
            cache.removeObject(forKey: key as NSString)
            return nil
        }
        return result
    }

    private func cacheKey(path: String, namespace: String, maxPixelSize: PixelSize?) -> String {
        let size = maxPixelSize.map { String(Int($0)) } ?? "orig"
        return "\(namespace)|\(size)|\(path)"
    }

    private static func cost(of image: UIImage) -> Int {
        guard let cgImage = image.cgImage else { return 1 }
        return cgImage.bytesPerRow * cgImage.height
    }

    /// 用 ImageIO 直接解出目标尺寸的缩略图：比 `UIImage(data:)` 之后再缩放少一次全尺寸位图。
    ///
    /// 标成 `nonisolated async` 是为了让解码离开主线程 —— 原实现在 `.task` 里解码，
    /// 继承的是 MainActor，大图会直接卡住滚动。
    private nonisolated static func decode(
        _ data: Data,
        maxPixelSize: PixelSize?,
        scale: CGFloat,
        path: String
    ) async throws -> UIImage {
        func fallback() throws -> UIImage {
            guard let image = UIImage(data: data) else {
                throw APIError(summary: "图片数据无效", detail: "无法将 \(path) 解码为图片。")
            }
            return image
        }
        guard let maxPixelSize else { return try fallback() }
        let pixelLimit = max(Int((maxPixelSize * scale).rounded()), 1)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            return try fallback()
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixelLimit,
        ]
        guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return try fallback()
        }
        return UIImage(cgImage: thumbnail, scale: scale, orientation: .up)
    }
}

private actor IconDiskCache {
    private let directory = URL.cachesDirectory.appending(path: "Sophia/identity-icons", directoryHint: .isDirectory)
    private let maxEntries = 128
    private let maxEntryBytes = 256 * 1024

    func load(_ key: String, lifetime: TimeInterval) -> (data: Data, expiresAt: Date)? {
        let file = fileURL(for: key)
        guard let modifiedAt = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate else {
            return nil
        }
        let expiresAt = modifiedAt.addingTimeInterval(lifetime)
        guard expiresAt > Date() else {
            try? FileManager.default.removeItem(at: file)
            return nil
        }
        guard let data = try? Data(contentsOf: file) else { return nil }
        return (data, expiresAt)
    }

    func save(_ image: UIImage, for key: String) {
        guard let data = image.pngData(), data.count <= maxEntryBytes else { return }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: fileURL(for: key), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            return
        }

        let dateKey: URLResourceKey = .contentModificationDateKey
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [dateKey], options: [.skipsHiddenFiles]
        ), files.count > maxEntries else { return }
        let newestFirst = files.map { file in
            (file: file, modifiedAt: (try? file.resourceValues(forKeys: [dateKey]).contentModificationDate) ?? .distantPast)
        }.sorted { $0.modifiedAt > $1.modifiedAt }
        for entry in newestFirst.dropFirst(maxEntries) {
            try? FileManager.default.removeItem(at: entry.file)
        }
    }

    private func fileURL(for key: String) -> URL {
        let name = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appending(path: "\(name).png")
    }
}
