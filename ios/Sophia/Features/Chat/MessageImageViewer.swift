import Photos
import SwiftUI
import UIKit

struct AgentAvatarView: View {
    @EnvironmentObject private var model: AppModel
    let name: String
    let url: String?
    let tint: Color
    let size: CGFloat
    var preview: UIImage?
    @State private var loaded: (request: ChatImageLoader.IconRequest, image: UIImage?)?

    private var request: ChatImageLoader.IconRequest? {
        guard preview == nil, let url, !url.isEmpty else { return nil }
        // 聊天列表、输入栏和设置共用同一份缩略图。
        return .init(path: url, namespace: model.authenticatedImageCacheNamespace, maxPixelSize: max(size, 48), kind: .agentAvatar)
    }

    var body: some View {
        let request = request
        let result = loaded?.request == request ? loaded : nil
        let image = preview ?? request.flatMap { ChatImageLoader.shared.cachedIcon($0) } ?? result?.image
        return Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else if request == nil || result != nil || model.phase != .connected {
                Text(name.trimmingCharacters(in: .whitespacesAndNewlines).first.map { String($0).uppercased() } ?? "A")
                    .font(.system(size: size * 0.43, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(tint)
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
        .task(id: model.phase == .connected ? request : nil) {
            guard model.phase == .connected, let request, request.namespace == model.authenticatedImageCacheNamespace else { return }
            let image: UIImage?
            do {
                let client = try model.apiClient()
                image = try await ChatImageLoader.shared.icon(request) {
                    try await client.fileData(path: request.path)
                }
            } catch {
                image = nil
            }
            guard !Task.isCancelled, request.namespace == model.authenticatedImageCacheNamespace else { return }
            loaded = (request, image)
        }
    }
}

private func imageNamespace(_ server: String, environmentID: String?, jobID: String?) -> String {
    guard let environmentID, environmentID != "local" else { return server }
    return [server, environmentID, jobID ?? ""].joined(separator: "|")
}

/// 消息图片的统一入口。时间线只加载 280pt 缩略图；进入查看器后再按原尺寸解码，
/// 避免普通滚动为了少数会被打开的图片长期占用大块位图内存。
struct AuthenticatedMessageImage: View {
    enum Typography {
        case chat
        case app

        var detailFont: Font {
            switch self {
            case .chat: .chat(.detail)
            case .app: .sophia(.detail)
            }
        }
    }

    @EnvironmentObject private var appModel: AppModel

    let path: String
    var alt = ""
    var typography: Typography = .chat
    var environmentID: String? = nil
    var jobID: String? = nil

    @State private var image: UIImage?
    @State private var error: String?
    @State private var presentsViewer = false

    /// 时间线缩略图的展示边长上限。占位、解码降采样和 `maxHeight` 都得用同一个值，
    /// 否则占位和最终图片高度不一致。
    private static let thumbnailMaxSize: CGFloat = 280

    var body: some View {
        // 服务地址取成局部常量，下面几处缓存查询共用。
        let namespace = imageNamespace(appModel.authenticatedImageCacheNamespace, environmentID: environmentID, jobID: jobID)
        // 缓存命中就直接用真实图片渲染这一帧。异步等一帧再换，会让高度先按占位算一次
        // 再跳到实际值；这种跳动落在视口上方时就是「阅读位置被顶走」。
        let displayed = image ?? ChatImageLoader.shared.cachedImage(
            path: path, namespace: namespace, maxPixelSize: Self.thumbnailMaxSize
        )
        return Group {
            if let displayed {
                Button {
                    presentsViewer = true
                } label: {
                    Image(uiImage: displayed)
                        .resizable()
                        .scaledToFit()
                        .frame(maxHeight: Self.thumbnailMaxSize)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(Color.white.opacity(0.12), lineWidth: 1)
                        }
                        .overlay(alignment: .bottomTrailing) {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.chat(.compact, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 30, height: 30)
                                .background(Color.black.opacity(0.5), in: Circle())
                                .padding(8)
                                .accessibilityHidden(true)
                        }
                        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        // 记下真实渲染高度，下次这张图还没解码出来时占位就能预留同样的空间。
                        .onGeometryChange(for: CGFloat.self) { geometry in
                            geometry.size.height
                        } action: { height in
                            ChatImageLoader.shared.rememberThumbnailHeight(
                                height, path: path, namespace: namespace, maxPixelSize: Self.thumbnailMaxSize
                            )
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(alt.isEmpty ? "查看图片".localizedForApp : "\("查看图片".localizedForApp): \(alt)")
                .accessibilityHint("打开支持缩放的图片查看器".localizedForApp)
                .fullScreenCover(isPresented: $presentsViewer) {
                    MessageImageViewer(path: path, thumbnail: displayed, environmentID: environmentID, jobID: jobID)
                }
            } else if let error {
                Button {
                    appModel.present(APIError(summary: "图片加载失败", detail: error))
                } label: {
                    Label("图片加载失败，查看详情".localizedForApp, systemImage: "photo.badge.exclamationmark")
                        .font(typography.detailFont)
                        .foregroundStyle(SophiaTheme.failed)
                }
                .buttonStyle(.plain)
            } else {
                // 之前渲染过就按记下的高度占位，图片落地不会改变内容高度。首次加载拿不到
                // 尺寸，只能给一个固定值，那一次高度变化要彻底消掉得让消息带上图片尺寸。
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .frame(
                        height: ChatImageLoader.shared.knownThumbnailHeight(
                            path: path, namespace: namespace, maxPixelSize: Self.thumbnailMaxSize
                        ) ?? 80
                    )
                    .accessibilityLabel("正在加载图片".localizedForApp)
            }
        }
        .task(id: appModel.phase == .connected ? [path, namespace] : nil) {
            guard appModel.phase == .connected else { return }
            image = nil
            error = nil
            do {
                let client = try appModel.apiClient()
                let thumbnail = try await ChatImageLoader.shared.image(
                    path: path,
                    namespace: namespace,
                    maxPixelSize: Self.thumbnailMaxSize
                ) {
                    try await client.fileData(path: path, environmentID: environmentID, jobID: jobID)
                }
                guard !Task.isCancelled else { return }
                image = thumbnail
            } catch let apiError as APIError {
                guard !Task.isCancelled else { return }
                error = apiError.detail
            } catch {
                guard !Task.isCancelled else { return }
                self.error = String(describing: error)
            }
        }
    }
}

/// 全屏图片查看器。手势状态与已提交状态分开保存，缩放过程连续，手势结束后再
/// 把比例和位移收敛到合法范围，避免图片被拖到再也找不回来的位置。
private struct MessageImageViewer: View {
    private enum SaveStatus {
        case idle, saving, saved
    }

    @EnvironmentObject private var appModel: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let path: String
    let thumbnail: UIImage
    var environmentID: String? = nil
    var jobID: String? = nil

    @State private var original: ChatImageLoader.LoadedImage?
    @State private var scale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var loadError: PresentedError?
    @State private var errorDetails: PresentedError?
    @State private var saveStatus = SaveStatus.idle
    @GestureState private var gestureMagnification: CGFloat = 1
    @GestureState private var gestureTranslation: CGSize = .zero

    private let minimumScale: CGFloat = 0.25
    private let maximumScale: CGFloat = 5
    private let zoomStep: CGFloat = 0.25

    private var displayedImage: UIImage { original?.image ?? thumbnail }

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                Color(red: 7.0 / 255.0, green: 10.0 / 255.0, blue: 16.0 / 255.0)
                    .ignoresSafeArea()

                imageCanvas(in: proxy.size)

                chrome(safeAreaInsets: proxy.safeAreaInsets, containerSize: proxy.size)
            }
        }
        .preferredColorScheme(.dark)
        .task(id: path) {
            await loadOriginalImage()
        }
        .sophiaSheet(item: $errorDetails) { error in
            ErrorDetailView(error: error)
        }
    }

    private func imageCanvas(in containerSize: CGSize) -> some View {
        let visibleScale = clampedScale(scale * gestureMagnification)
        let visibleOffset = clampedOffset(
            CGSize(
                width: offset.width + gestureTranslation.width,
                height: offset.height + gestureTranslation.height
            ),
            scale: visibleScale,
            containerSize: containerSize
        )

        return ZStack {
            Color.clear
            Image(uiImage: displayedImage)
                .resizable()
                .scaledToFit()
                .frame(width: containerSize.width, height: containerSize.height)
                .scaleEffect(visibleScale)
                .offset(visibleOffset)
                .shadow(color: .black.opacity(0.42), radius: 24, y: 12)
                .allowsHitTesting(false)
                .accessibilityLabel("图片".localizedForApp)
        }
        .contentShape(Rectangle())
        .gesture(tapGesture(in: containerSize))
        .simultaneousGesture(zoomAndPanGesture(in: containerSize))
    }

    private func chrome(safeAreaInsets: EdgeInsets, containerSize: CGSize) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                viewerButton(
                    systemImage: "xmark",
                    accessibilityLabel: "关闭图片查看器".localizedForApp,
                    action: { dismiss() }
                )

                Spacer(minLength: 0)

                HStack(spacing: 3) {
                    viewerButton(
                        systemImage: "minus",
                        accessibilityLabel: "缩小".localizedForApp,
                        disabled: scale <= minimumScale,
                        action: { setScale(scale - zoomStep, in: containerSize) }
                    )

                    Button {
                        resetView()
                    } label: {
                        Text("\(Int((scale * 100).rounded()))%")
                            .font(.sophia(.detail, weight: .semibold, design: .monospaced))
                            .frame(minWidth: 58, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("恢复适合屏幕".localizedForApp)

                    viewerButton(
                        systemImage: "plus",
                        accessibilityLabel: "放大".localizedForApp,
                        disabled: scale >= maximumScale,
                        action: { setScale(scale + zoomStep, in: containerSize) }
                    )
                }
                .padding(3)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 11, style: .continuous))

                Spacer(minLength: 0)

                viewerButton(
                    systemImage: "arrow.counterclockwise",
                    accessibilityLabel: "恢复适合屏幕".localizedForApp,
                    disabled: scale == 1 && offset == .zero,
                    action: resetView
                )
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .padding(.top, max(safeAreaInsets.top, 10))

            Spacer()

            VStack(spacing: 8) {
                if let loadError {
                    Button {
                        errorDetails = loadError
                    } label: {
                        Label("原图加载失败，查看详情".localizedForApp, systemImage: "exclamationmark.triangle.fill")
                            .font(.sophia(.detail))
                            .foregroundStyle(.white)
                    }
                    .buttonStyle(.plain)
                } else if original == nil {
                    Label {
                        Text("正在载入原图…".localizedForApp)
                    } icon: {
                        ProgressView().controlSize(.small).tint(.white)
                    }
                    .font(.sophia(.detail))
                    .foregroundStyle(.white.opacity(0.72))
                }

                saveButton

                Text("轻点关闭 · 双指或双击缩放 · 放大后拖动".localizedForApp)
                    .font(.sophia(.compact))
                    .foregroundStyle(.white.opacity(0.56))
            }
            .padding(.horizontal, 14)
            .padding(.bottom, max(safeAreaInsets.bottom, 12))
        }
    }

    private var saveButton: some View {
        Button {
            guard saveStatus == .idle, let data = original?.originalData else { return }
            saveStatus = .saving
            Task { await saveToPhotos(data) }
        } label: {
            Group {
                switch saveStatus {
                case .idle:
                    Label("保存到相册".localizedForApp, systemImage: "square.and.arrow.down")
                case .saving:
                    Label {
                        Text("正在保存…".localizedForApp)
                    } icon: {
                        ProgressView().controlSize(.small).tint(.white)
                    }
                case .saved:
                    Label("已保存到相册".localizedForApp, systemImage: "checkmark")
                }
            }
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .background(.ultraThinMaterial, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(original?.originalData == nil || saveStatus != .idle)
        .opacity(original?.originalData == nil ? 0.4 : 1)
        .accessibilityIdentifier("chat-image-save-to-photos")
    }

    private func saveToPhotos(_ data: Data) async {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else {
            errorDetails = PresentedError(
                title: "保存到相册失败",
                detail: "请在系统设置中允许 Sophia 添加照片。".localizedForApp
            )
            saveStatus = .idle
            return
        }

        do {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }
            saveStatus = .saved
            UIAccessibility.post(notification: .announcement, argument: "已保存到相册".localizedForApp)
        } catch {
            errorDetails = PresentedError(title: "保存到相册失败", detail: String(describing: error))
            saveStatus = .idle
        }
    }

    private func viewerButton(
        systemImage: String,
        accessibilityLabel: String,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.sophia(.control, weight: .semibold))
                .frame(width: 44, height: 44)
                .background(.ultraThinMaterial, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.34 : 1)
        .accessibilityLabel(accessibilityLabel)
    }

    private func zoomAndPanGesture(in containerSize: CGSize) -> some Gesture {
        let magnify = MagnifyGesture(minimumScaleDelta: 0)
            .updating($gestureMagnification) { value, state, _ in
                state = value.magnification
            }
            .onEnded { value in
                let nextScale = clampedScale(scale * value.magnification)
                scale = nextScale
                offset = clampedOffset(offset, scale: nextScale, containerSize: containerSize)
            }

        let drag = DragGesture(minimumDistance: 0)
            .updating($gestureTranslation) { value, state, _ in
                if clampedScale(scale * gestureMagnification) > 1 {
                    state = value.translation
                }
            }
            .onEnded { value in
                guard scale > 1 else {
                    offset = .zero
                    return
                }
                offset = clampedOffset(
                    CGSize(width: offset.width + value.translation.width, height: offset.height + value.translation.height),
                    scale: scale,
                    containerSize: containerSize
                )
            }

        return magnify.simultaneously(with: drag)
    }

    private func tapGesture(in containerSize: CGSize) -> some Gesture {
        TapGesture(count: 2)
            .exclusively(before: TapGesture(count: 1))
            .onEnded { value in
                switch value {
                case .first:
                    if scale == 1 {
                        setScale(2, in: containerSize)
                    } else {
                        resetView()
                    }
                case .second:
                    dismiss()
                }
            }
    }

    private func setScale(_ proposed: CGFloat, in containerSize: CGSize) {
        let nextScale = clampedScale(proposed)
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
            scale = nextScale
            offset = clampedOffset(offset, scale: nextScale, containerSize: containerSize)
        }
    }

    private func resetView() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            scale = 1
            offset = .zero
        }
    }

    private func clampedScale(_ value: CGFloat) -> CGFloat {
        min(maximumScale, max(minimumScale, value))
    }

    private func clampedOffset(_ proposed: CGSize, scale: CGFloat, containerSize: CGSize) -> CGSize {
        guard scale > 1 else { return .zero }
        let fitted = aspectFitSize(imageSize: displayedImage.size, containerSize: containerSize)
        let horizontalLimit = max(0, (fitted.width * scale - containerSize.width) / 2)
        let verticalLimit = max(0, (fitted.height * scale - containerSize.height) / 2)
        return CGSize(
            width: min(horizontalLimit, max(-horizontalLimit, proposed.width)),
            height: min(verticalLimit, max(-verticalLimit, proposed.height))
        )
    }

    private func aspectFitSize(imageSize: CGSize, containerSize: CGSize) -> CGSize {
        guard imageSize.width > 0, imageSize.height > 0,
              containerSize.width > 0, containerSize.height > 0 else { return .zero }
        let ratio = min(containerSize.width / imageSize.width, containerSize.height / imageSize.height)
        return CGSize(width: imageSize.width * ratio, height: imageSize.height * ratio)
    }

    @MainActor
    private func loadOriginalImage() async {
        original = nil
        loadError = nil
        do {
            let client = try appModel.apiClient()
            let loadedImage = try await ChatImageLoader.shared.loadImage(
                path: path,
                namespace: imageNamespace(appModel.authenticatedImageCacheNamespace, environmentID: environmentID, jobID: jobID),
                maxPixelSize: nil
            ) {
                try await client.fileData(path: path, environmentID: environmentID, jobID: jobID)
            }
            guard !Task.isCancelled else { return }
            original = loadedImage
        } catch {
            guard !Task.isCancelled else { return }
            if let apiError = error as? APIError {
                loadError = PresentedError(title: apiError.summary, detail: apiError.detail)
            } else {
                loadError = PresentedError(
                    title: "图片加载失败",
                    detail: String(describing: error)
                )
            }
        }
    }
}
