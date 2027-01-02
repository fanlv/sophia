import SwiftUI
import UIKit

enum SophiaTheme {
    // Cool botanical neutrals keep the green hierarchy crisp in both appearances.
    static let canvas = dynamic(light: 0xF3F7F4, dark: 0x070D09)
    static let surface = dynamic(light: 0xFCFEFC, dark: 0x0F1712)
    static let elevated = dynamic(light: 0xE7EEE9, dark: 0x18221B)
    static let primaryText = dynamic(light: 0x142019, dark: 0xF0F7F2)
    static let secondaryText = dynamic(light: 0x5D6C62, dark: 0xA3B2A7)
    static let divider = dynamic(light: 0xCDD9D0, dark: 0x2C3A30)
    static let fieldFill = dynamic(light: 0xF1F5F2, dark: 0x18221B)
    static let fieldBorder = dynamic(light: 0xE0E7E1, dark: 0x2C3A30)
    static let segmentedTrack = dynamic(light: 0xEBF1ED, dark: 0x18221B)
    static let segmentedSelection = dynamic(light: 0xFFFFFF, dark: 0x2A382E)
    static let segmentedSelectionShadow = Color.black.opacity(0.12)
    static let dialogBackdrop = Color.black.opacity(0.24)
    static let formButtonCornerRadius: CGFloat = 12

    // Forest green owns brand and primary actions; amber remains semantic warning.
    private static let lightAccent: UInt32 = 0x16A34A
    private static let darkAccent: UInt32 = 0x4ADE80
    static let accent = dynamic(light: lightAccent, dark: darkAccent)
    static let accentDeep = dynamic(light: 0x047857, dark: 0x22C55E)
    static let accentSoft = dynamic(light: 0x22C55E, dark: 0x16A34A)
    static let planBadgeBackground = Color(uiColor: UIColor { traits in
        let isDark = traits.userInterfaceStyle == .dark
        return UIColor(rgb: isDark ? darkAccent : lightAccent).withAlphaComponent(isDark ? 0.14 : 0.11)
    })
    static let onAccent = dynamic(light: 0xFFFFFF, dark: 0x052E16)
    static let terminalGreen = dynamic(light: 0x059669, dark: 0x34D399)
    static let terminalGreenMuted = dynamic(light: 0x4D7C0F, dark: 0xA3E635)
    static let success = dynamic(light: 0x16A34A, dark: 0x4ADE80)
    static let connecting = dynamic(light: 0x2563EB, dark: 0x60A5FA)
    static let running = terminalGreen
    static let warning = dynamic(light: 0xA16207, dark: 0xFACC15)
    /// AI 提供商生命周期操作使用稳定的功能分色：安装绿、升级蓝、卸载红。
    static let installAction = dynamic(light: 0x15803D, dark: 0x4ADE80)
    static let upgradeAction = dynamic(light: 0x2563EB, dark: 0x60A5FA)
    static let onUpgradeAction = dynamic(light: 0xFFFFFF, dark: 0x07152E)
    static let softwareUpdate = upgradeAction
    static let uninstallAction = dynamic(light: 0xDC2626, dark: 0xF87171)
    static let onUninstallAction = dynamic(light: 0xFFFFFF, dark: 0x2B070B)
    static let failed = dynamic(light: 0xB62435, dark: 0xFF5364)
    static let chatStop = Color(red: 239 / 255, green: 68 / 255, blue: 68 / 255)
    static let onDanger = dynamic(light: 0xFFFFFF, dark: 0x190205)
    static let stopped = dynamic(light: 0x686159, dark: 0xA39B91)

    // Code surfaces deliberately stay dark: this is the focused hacker-console moment.
    static let terminalBackground = dynamic(light: 0x10130F, dark: 0x040704)
    static let terminalText = dynamic(light: 0x42E978, dark: 0x62FF98)
    static let terminalBorder = dynamic(light: 0x285F39, dark: 0x245D36)

    // The total series keeps the brand green. Categorical chart series span
    // distinct hues so overlapping lines remain easy to identify in either appearance.
    static let chartPrimary = accent
    static let chartForest = accentDeep
    static let chartGreen = terminalGreen
    static let chartMutedGreen = terminalGreenMuted
    static let chartGraphite = dynamic(light: 0x4F4942, dark: 0xC4BBB0)
    static let chartBlue = dynamic(light: 0x2563EB, dark: 0x60A5FA)
    static let chartOrange = dynamic(light: 0xC2410C, dark: 0xFB923C)
    static let chartViolet = dynamic(light: 0x7C3AED, dark: 0xA78BFA)
    static let chartRose = dynamic(light: 0xBE185D, dark: 0xF472B6)
    static let chartCyan = dynamic(light: 0x0E7490, dark: 0x22D3EE)
    static let chartAmber = dynamic(light: 0xA16207, dark: 0xFACC15)

    // 消息库按来源固定着色，让当前项目、全部项目和发送历史可以快速扫视区分。

    static func statusColor(_ status: String) -> Color {
        switch status.lowercased() {
        case "running": running
        case "pending", "awaitinginput", "stepstopping": warning
        case "completed": success
        case "failed", "timedout": failed
        default: stopped
        }
    }

    static func agentTint(_ seed: String?) -> Color {
        guard let seed, !seed.isEmpty else { return accent }
        let checksum = seed.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        let palette = [chartPrimary, chartGreen, chartForest, chartMutedGreen, chartGraphite]
        return palette[checksum % palette.count]
    }

    static func agentTint(_ agent: AgentSummary) -> Color {
        agentTint(agent.id, color: agent.color)
    }

    static func agentTint(_ id: String, color configured: String?) -> Color {
        guard let configuredColor = configured,
              let color = color(hex: configuredColor) else {
            return agentTint(id)
        }
        return color
    }

    private static func color(hex value: String) -> Color? {
        let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let digits = value.hasPrefix("#") ? String(value.dropFirst()) : value
        guard digits.count == 6, let rgb = UInt32(digits, radix: 16) else { return nil }
        return Color(
            .sRGB,
            red: Double((rgb >> 16) & 0xff) / 255,
            green: Double((rgb >> 8) & 0xff) / 255,
            blue: Double(rgb & 0xff) / 255,
            opacity: 1
        )
    }

    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            UIColor(rgb: traits.userInterfaceStyle == .dark ? dark : light)
        })
    }
}

/// 排版档位。每一档同时给出设计基准磅值和动态字体的缩放基准；`UIFontMetrics` 会按对应
/// text style 响应系统辅助功能字号，同时保留这里定义的页面视觉层级。
enum SophiaFontSize {
    /// 品牌页的大标题。
    case display
    /// 卡片与弹窗标题。
    case large
    /// 段落标题，对应 Markdown `###`。
    case headline
    /// 聊天正文。中英混排的阅读档，也是用户气泡与 AI 提供商气泡唯一的正文尺寸 ——
    /// 两侧此前分别用 `.control` 和 `.regular`，同一条会话里一大一小。
    case reading
    /// 常规正文与列表主标题。
    case regular
    /// 控件与次级标题。
    case control
    /// 辅助说明。
    case detail
    /// 角标与时间戳。
    case compact
    /// 极小的状态标签；不用于段落正文。
    case tiny
    /// 小尺寸状态图标；不承载可阅读正文。
    case micro

    var pointSize: CGFloat {
        switch self {
        case .display: 28
        case .large: 20
        case .headline: 18
        case .reading: 16.5
        case .regular: 15
        case .control: 15
        case .detail: 13
        case .compact: 11
        case .tiny: 9
        case .micro: 7
        }
    }

    fileprivate var textStyle: UIFont.TextStyle {
        switch self {
        case .display: .largeTitle
        case .large, .headline: .title3
        case .reading, .regular: .body
        case .control: .subheadline
        case .detail: .footnote
        case .compact, .tiny, .micro: .caption2
        }
    }
}

/// 同一套档位在不同页面上的整体大小。聊天页文字密度远高于其它页面，全局梯放在那里偏大，
/// 所以给它单独一档整体缩小的刻度 —— 想再调聊天页字号，只改 `chatReduction` 一个数字，
/// 不必逐个调用点改档，也不会波及任务列表、设置和统计页。
enum SophiaTypeScale {
    /// 除聊天页以外的全部页面。
    case app
    /// 聊天页。
    case chat

    /// 聊天页相对全局梯收掉的磅值。
    private static let chatReduction: CGFloat = 2.5
    /// 时间戳与状态文字的最小基准字号。
    private static let chatFloor: CGFloat = 9

    fileprivate func pointSize(for size: SophiaFontSize) -> CGFloat {
        switch self {
        case .app: size.pointSize
        case .chat: max(size.pointSize - Self.chatReduction, Self.chatFloor)
        }
    }
}

extension Font {
    /// 全 App 的字体入口。`weight`/`design` 收的是 UIKit 类型，调用点照旧写
    /// `.semibold`、`.monospaced` 这样的字面量。
    static func sophia(
        _ size: SophiaFontSize,
        weight: UIFont.Weight = .regular,
        design: UIFontDescriptor.SystemDesign = .default
    ) -> Font {
        Font(SophiaTypeface.uiFont(size, weight: weight, design: design))
    }

    /// 聊天页的字体入口：档位语义与 `quartet` 完全一致，只是整体小一号。
    static func chat(
        _ size: SophiaFontSize,
        weight: UIFont.Weight = .regular,
        design: UIFontDescriptor.SystemDesign = .default
    ) -> Font {
        Font(SophiaTypeface.uiFont(size, weight: weight, design: design, scale: .chat))
    }
}

struct SophiaRefreshButton: View {
    static let symbol = "arrow.clockwise"

    var title: LocalizedStringKey = "刷新"
    var systemImage = SophiaRefreshButton.symbol
    var isLoading = false
    var compact = false
    var showsTitle = false
    var showsBackground = true
    let action: () -> Void

    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if isLoading {
                    ProgressView()
                        .controlSize(compact ? .mini : .small)
                        .tint(SophiaTheme.accentDeep)
                } else {
                    Image(systemName: systemImage)
                        .font(compact ? .chat(.detail, weight: .semibold) : .sophia(.control, weight: .semibold))
                }
                if showsTitle {
                    Text(title)
                        .font(.sophia(.control, weight: .semibold))
                }
            }
            .foregroundStyle(SophiaTheme.accentDeep)
            .padding(.horizontal, showsTitle ? 10 : 0)
            .frame(minWidth: compact ? 30 : 34, minHeight: compact ? 30 : 34)
            .background(showsBackground ? SophiaTheme.accent.opacity(0.11) : .clear,
                        in: RoundedRectangle(cornerRadius: compact ? 8 : 10))
            .opacity(isEnabled ? 1 : 0.55)
            .frame(minWidth: compact ? 30 : 44, minHeight: compact ? 30 : 44)
            .contentShape(.interaction, Rectangle().inset(by: compact ? -7 : 0))
        }
        .buttonStyle(.plain)
        .disabled(isLoading)
        .accessibilityLabel(Text(title))
    }
}

/// 聊天页共用的阅读宽度、内边距和触控尺寸。
enum SophiaChatMetrics {
    static let timelineHorizontalPadding: CGFloat = 14
    static let workspaceHorizontalPadding: CGFloat = 9
    static let footerActionSize: CGFloat = 44
    static let footerActionMinimumWidth: CGFloat = 24
    @MainActor static var readingColumnMaxWidth: CGFloat {
        UIDevice.current.userInterfaceIdiom == .pad ? 780 : .infinity
    }

    /// 气泡占内容宽度的比例。余下的空间留给同一行的复制按钮、时间戳和左侧留白。
    private static let bubbleWidthRatio: CGFloat = 0.72
    /// 窄屏下限。这一档的实际宽度由气泡行自身的挤压决定，此处只保证不比原来更窄。
    private static let bubbleMinWidth: CGFloat = 320
    /// 宽屏上限，用于约束单行阅读长度。
    private static let bubbleMaxWidth: CGFloat = 620

    /// 用户侧气泡的宽度上限。`contentWidth` 是聊天时间线扣掉水平内边距后的可用宽度，
    /// 尚未测量到（为 0）时退回下限。
    static func userBubbleMaxWidth(contentWidth: CGFloat) -> CGFloat {
        guard contentWidth > 0 else { return bubbleMinWidth }
        return min(max(contentWidth * bubbleWidthRatio, bubbleMinWidth), bubbleMaxWidth)
    }
}

/// 全 App 统一的勾选式布尔控件。视觉元素保持紧凑，但整行仍保留至少 44pt 的点击区域。
/// 常规表单使用 `trailing` 将状态放在行尾；密集表格使用 `compact` 把标签和状态收在一起；
/// 已有行容器的场景可使用 `bare`，只显示勾选图标。
struct SophiaCheckmarkToggleStyle: ToggleStyle {
    enum Layout {
        case trailing
        case compact
        case bare
    }

    let layout: Layout
    let activeColor: Color

    @Environment(\.isEnabled) private var isEnabled

    init(layout: Layout = .trailing, activeColor: Color = SophiaTheme.accent) {
        self.layout = layout
        self.activeColor = activeColor
    }

    func makeBody(configuration: Configuration) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.12)) {
                configuration.isOn.toggle()
            }
        } label: {
            switch layout {
            case .trailing:
                HStack(spacing: 12) {
                    configuration.label
                    Spacer(minLength: 8)
                    checkmark(isOn: configuration.isOn)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            case .compact:
                HStack(spacing: 4) {
                    checkmark(isOn: configuration.isOn)
                    configuration.label
                }
                .padding(.horizontal, 7)
                .frame(height: 28)
                .background(
                    configuration.isOn ? activeColor.opacity(0.08) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
                .overlay {
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .stroke(
                            configuration.isOn ? activeColor.opacity(0.24) : SophiaTheme.divider.opacity(0.72)
                        )
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            case .bare:
                checkmark(isOn: configuration.isOn)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1 : 0.45)
        .accessibilityValue((configuration.isOn ? "已启用" : "已停用").localizedForApp)
    }

    private func checkmark(isOn: Bool) -> some View {
        Image(systemName: isOn ? "checkmark.square.fill" : "square")
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(isOn ? activeColor : SophiaTheme.secondaryText)
            .accessibilityHidden(true)
    }
}

/// 中英混排的字体栈。
///
/// 混排“不好看”的根因不是某一种字体丑，而是拉丁和汉字来自两套互不相干的设计：SF Pro 的
/// x 高度、字重曲线和竖直居中都跟苹方对不上，同一段里英文显得偏小偏高、中文偏大偏低；
/// 实测纯拉丁行的自然行高只有汉字行的 84%（1.18em vs 1.40em），中英交替的段落基线一直在跳。
/// 所以正文换成中英同源的字族：思源黑体 SC（Noto Sans SC，SIL OFL）的拉丁与汉字出自同一
/// 套设计，整段的 x 高度、字重和行高是一条线，混排的节奏才对得上。
///
/// 想换字体只改 `family` 一行。字族没装上（打包漏文件、文件损坏）时自动退回系统的
/// SF Pro + 苹方，不会出现豆腐块。
///
/// 注意：给字体描述符追加符号特征（`.bold`/`.italic`）会丢掉 cascade list，汉字随即
/// 退回系统回退。所以需要加粗的地方要在这里按字重取字体，而不是在 `Text` 上套 `.bold()`。
enum SophiaTypeface {
    /// 正文字族。
    private static let family: Family = .notoSansSC

    enum Family {
        /// SF Pro + 苹方，系统默认栈。
        case system
        /// 思源黑体 SC，随 App 打包；GB2312 子集，约 2.4MB/字重。
        case notoSansSC

        /// 该字族在此字重下的字面名，`nil` 表示走系统栈。
        fileprivate func face(for weight: UIFont.Weight) -> String? {
            switch self {
            case .system:
                nil
            case .notoSansSC:
                // 只打包了 400/500/700 三个字重：常规、强调（标题与 semibold）、加粗。
                switch weight.rawValue {
                case ..<UIFont.Weight.medium.rawValue: "NotoSansSC-Regular"
                case ..<UIFont.Weight.bold.rawValue: "NotoSansSC-Medium"
                default: "NotoSansSC-Bold"
                }
            }
        }
    }

    static func uiFont(
        _ size: SophiaFontSize,
        weight: UIFont.Weight = .regular,
        design: UIFontDescriptor.SystemDesign = .default,
        scale: SophiaTypeScale = .app
    ) -> UIFont {
        // 每次求值都要重建描述符的话，一屏聊天要造上百个字体；档位组合本身很少，缓存住。
        // 缓存键里存的是缩放后的磅值，所以两套刻度天然不会互相命中。
        let pointSize = UIFontMetrics(forTextStyle: size.textStyle)
            .scaledValue(for: scale.pointSize(for: size))
        let key = Key(pointSize: pointSize, weight: weight.rawValue, design: design.rawValue)
        if let hit = cache.font(for: key) { return hit }
        let font = build(pointSize: pointSize, weight: weight, design: design)
        cache.store(font, for: key)
        return font
    }

    private static func build(
        pointSize: CGFloat,
        weight: UIFont.Weight,
        design: UIFontDescriptor.SystemDesign
    ) -> UIFont {
        // `.default` 之外的设计（等宽、圆体）是拉丁字形本身的诉求，正文字族没有对应字面，
        // 所以拉丁保留 SF Mono / SF Rounded，只把汉字接到正文字族上。
        guard design == .default, let face = family.face(for: weight), cache.isInstalled(face) else {
            let latin = UIFont.systemFont(ofSize: pointSize, weight: weight)
            // withDesign 会保留字重，`.default` 时等价于原描述符。
            let base = latin.fontDescriptor.withDesign(design) ?? latin.fontDescriptor
            return cascading(base, to: hanCascade(for: weight), pointSize: pointSize)
        }
        // 字族已经同时覆盖中英文，cascade 只用来兜住子集里没有的生僻字和繁体。
        let base = UIFontDescriptor(fontAttributes: [.name: face])
        return cascading(base, to: [pingFangFace(for: weight)], pointSize: pointSize)
    }

    /// 汉字的回退顺序：先用正文字族，字族取不到或子集缺字时落到苹方。
    private static func hanCascade(for weight: UIFont.Weight) -> [String] {
        [family.face(for: weight), pingFangFace(for: weight)].compactMap { $0 }
    }

    /// 只保留确认装机的字面。名字匹配不上时 CoreText 会替换成 Helvetica 之类完全没有
    /// 汉字的字体，所以宁可丢掉这一级、把汉字交回系统回退。
    private static func cascading(
        _ base: UIFontDescriptor,
        to faces: [String],
        pointSize: CGFloat
    ) -> UIFont {
        let installed = faces.filter { cache.isInstalled($0) }
        guard !installed.isEmpty else { return UIFont(descriptor: base, size: pointSize) }
        let descriptor = base.addingAttributes([
            .cascadeList: installed.map { UIFontDescriptor(fontAttributes: [.name: $0]) }
        ])
        return UIFont(descriptor: descriptor, size: pointSize)
    }

    /// 最后一级汉字兜底。苹方一定装机，但公开家族里最重的只有 Semibold ——
    /// `PingFangSC-Bold` 并不存在，直接引用会被静默替换成 Helvetica。
    private static func pingFangFace(for weight: UIFont.Weight) -> String {
        switch weight.rawValue {
        case ..<UIFont.Weight.thin.rawValue: "PingFangSC-Ultralight"
        case ..<UIFont.Weight.light.rawValue: "PingFangSC-Thin"
        case ..<UIFont.Weight.regular.rawValue: "PingFangSC-Light"
        case ..<UIFont.Weight.medium.rawValue: "PingFangSC-Regular"
        // medium 与 semibold 都落到 Medium：中文的“强调”字重就是它。
        case ..<UIFont.Weight.bold.rawValue: "PingFangSC-Medium"
        default: "PingFangSC-Semibold"
        }
    }

    fileprivate struct Key: Hashable {
        let pointSize: CGFloat
        let weight: CGFloat
        let design: String
    }

    private static let cache = Cache()
}

/// `Font.quartet` 是非隔离的静态方法，聊天时间线里 Markdown 解析也会在主线程之外的
/// 上下文里取字体，所以缓存自己上锁。
private final class Cache: @unchecked Sendable {
    private let lock = NSLock()
    private var fonts: [SophiaTypeface.Key: UIFont] = [:]
    private var installed: [String: Bool] = [:]

    func font(for key: SophiaTypeface.Key) -> UIFont? {
        lock.lock()
        defer { lock.unlock() }
        return fonts[key]
    }

    func store(_ font: UIFont, for key: SophiaTypeface.Key) {
        lock.lock()
        defer { lock.unlock() }
        fonts[key] = font
    }

    func isInstalled(_ face: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if let known = installed[face] { return known }
        // UIFont(name:) 对不存在的字面返回 nil，正好用来做装机校验。
        let known = UIFont(name: face, size: 12) != nil
        installed[face] = known
        return known
    }
}

private extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(
            red: CGFloat((rgb >> 16) & 0xff) / 255,
            green: CGFloat((rgb >> 8) & 0xff) / 255,
            blue: CGFloat(rgb & 0xff) / 255,
            alpha: 1
        )
    }
}

struct MainAgentLogoView: View {
    @EnvironmentObject private var model: AppModel
    @State private var loaded: (request: ChatImageLoader.IconRequest, image: UIImage?)?
    let size: CGFloat

    var body: some View {
        let request = model.mainAgentLogoRequest
        let image = request.flatMap { ChatImageLoader.shared.cachedIcon($0) }
            ?? (loaded?.request == request ? loaded?.image : nil)
        return Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                PulseMark()
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size / 4))
        .accessibilityHidden(true)
        .task(id: request) {
            guard let request else { return }
            let image = await model.loadMainAgentLogo(request)
            guard !Task.isCancelled, model.mainAgentLogoRequest == request else { return }
            loaded = (request, image)
        }
    }
}

private struct PulseMark: View {
    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<4, id: \.self) { index in
                RoundedRectangle(cornerRadius: 2)
                    .fill(index == 2 ? SophiaTheme.accent : SophiaTheme.terminalGreenMuted.opacity(0.58))
                    .frame(width: 4, height: [12, 24, 36, 18][index])
            }
        }
        .accessibilityHidden(true)
    }
}

/// One shared rhythm for every "a run is in flight" cue. Motion is derived from the timeline's date instead
/// of a one-shot `onAppear` state change: list refreshes, disabled-animation transactions and foregrounding
/// can interrupt an implicit `repeatForever` animation and leave it frozen forever, while a timeline simply
/// resumes at the current point in the cycle.
enum SophiaRunningMotion {
    /// One inhale plus exhale of a breathing cue.
    static let breathPeriod: Double = 1.5
    /// One lap of a highlight travelling around a border.
    static let sweepPeriod: Double = 1.4
    /// 30 fps keeps the small status marks fluid without making every live row redraw at 120 fps.
    static let minimumFrameInterval: Double = 1.0 / 30.0

    static func breathProgress(at date: Date) -> Double {
        let phase = cycleProgress(at: date, period: breathPeriod)
        let mirrored = phase < 0.5 ? phase * 2 : (1 - phase) * 2
        // Smoothstep produces a soft inhale/exhale with no velocity jump at either end.
        return mirrored * mirrored * (3 - 2 * mirrored)
    }

    static func sweepProgress(at date: Date) -> Double {
        cycleProgress(at: date, period: sweepPeriod)
    }

    private static func cycleProgress(at date: Date, period: Double) -> Double {
        let elapsed = date.timeIntervalSinceReferenceDate
        return elapsed.truncatingRemainder(dividingBy: period) / period
    }
}

struct SophiaBackgroundHighlight: View {
    let startedAt: Date
    var cornerRadius: CGFloat = 8

    @State private var finishedHighlight: Date?
    private static let duration: TimeInterval = 1.2

    var body: some View {
        if finishedHighlight != startedAt {
            TimelineView(.animation) { frame in
                let elapsed = frame.date.timeIntervalSince(startedAt)
                let progress = min(1, max(0, elapsed / Self.duration))
                RoundedRectangle(cornerRadius: cornerRadius)
                    .fill(SophiaTheme.accent.opacity(0.28 * (1 - progress)))
            }
            .task(id: startedAt) {
                do { try await Task.sleep(for: .seconds(max(0, Self.duration + startedAt.timeIntervalSinceNow))) }
                catch { return }
                finishedHighlight = startedAt
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

struct SophiaRecordStatus: View {
    let title: String
    let tint: Color
    var isRunning = false
    var emphasized = true

    var body: some View {
        HStack(spacing: 4) {
            RunningBreathDot(color: tint, diameter: 5, active: isRunning)
            Text(title)
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, emphasized ? 7 : 0)
        .padding(.vertical, 3)
        .background(tint.opacity(emphasized ? 0.12 : 0), in: Capsule())
    }
}

/// A status dot that breathes while a run is in flight, for the places where one small mark stands in for a
/// whole list or card. Scale and opacity carry the motion, so the dot keeps the layout footprint of the
/// static dot it replaces and nothing beside it shifts as it moves.
struct RunningBreathDot: View {
    let color: Color
    var diameter: CGFloat = 7
    var active = true

    var body: some View {
        Group {
            if active {
                TimelineView(.animation(minimumInterval: SophiaRunningMotion.minimumFrameInterval)) { context in
                    let progress = SophiaRunningMotion.breathProgress(at: context.date)
                    dot
                        .scaleEffect(0.78 + 0.38 * progress)
                        .opacity(0.4 + 0.6 * progress)
                }
            } else {
                dot
            }
        }
        .accessibilityHidden(true)
    }

    private var dot: some View {
        Circle()
            .fill(color)
            .frame(width: diameter, height: diameter)
    }
}

/// The "a run is in flight" motion for a bordered surface: the border the surface already has becomes the
/// track for a travelling highlight, so a running card or tile reads as the same component, lit, rather than
/// as a spinner bolted on top of it. Nothing inside the border is touched.
struct RunningBorderSweep: View {
    let color: Color
    let track: Color
    var cornerRadius: CGFloat
    /// Matches the corner style of the surface being lit — a card built from a plain `RoundedRectangle`
    /// needs `.circular` here, or the highlight rides a slightly different contour than the card it traces.
    var cornerStyle: RoundedCornerStyle = .continuous
    var lineWidth: CGFloat = 1.5
    /// A parent already driven by an animation timeline can supply its date to avoid nesting another live
    /// schedule. Standalone cards leave this nil and receive their own resilient timeline.
    var timelineDate: Date? = nil

    /// The comet is a stack of short segments, brightest at the head, each trailing the one in front of it by
    /// `segmentStep` of the perimeter. The length is an exact multiple of the step on purpose: every point of the
    /// tail is then covered by the same number of segments, and the brightness falls off evenly. At 2.5 steps per
    /// segment the count oscillated between two and three and the tail rippled light-dark-light along a long
    /// border. The count is kept low deliberately — each segment re-trims the border path on every frame, and a
    /// hair of blur hides the remaining seams far more cheaply than more segments would.
    private static let segmentCount = 8
    private static let segmentLength: Double = 0.05
    private static let segmentStep: Double = 0.0125

    @ViewBuilder
    var body: some View {
        if let timelineDate {
            border(at: timelineDate)
        } else {
            TimelineView(.animation(
                minimumInterval: SophiaRunningMotion.minimumFrameInterval,
                paused: false
            )) { context in
                border(at: context.date)
            }
        }
    }

    private func border(at date: Date) -> some View {
        ZStack {
            // The full-perimeter border is the track the highlight travels along, and it keeps the weight and
            // hue the resting surface uses so the lit state is recognisably the same border.
            shape.strokeBorder(
                track,
                lineWidth: lineWidth
            )

            comet(phase: SophiaRunningMotion.sweepProgress(at: date))
        }
    }

    /// A bright head with a fading tail, walked along the border by *arc length*.
    ///
    /// The obvious implementation — rotating an angular gradient behind a border-shaped mask — is wrong for
    /// anything but a square. An angular gradient is uniform in *angle*, so on a wide card its stops cover
    /// wildly uneven amounts of perimeter: the head sprints along the long edges, crawls at the short ones,
    /// and the tail surfaces on the opposite edge at the same time, which reads as two dashes floating near
    /// the card rather than as one highlight tracing it. Trimming the border path instead is parameterised by
    /// length, so the highlight keeps its size and speed on a 34pt tile and on a full-width card alike.
    private func comet(phase: Double) -> some View {
        ZStack {
            // Tail first, head last: a ZStack draws later views on top, and the dim tail painted over the head
            // muddies exactly the part of the streak that should be brightest.
            ForEach(0..<Self.segmentCount, id: \.self) { index in
                RunningSweepSegment(
                    phase: phase - Double(Self.segmentCount - 1 - index) * Self.segmentStep,
                    length: Self.segmentLength,
                    cornerRadius: cornerRadius,
                    cornerStyle: cornerStyle,
                    // Sits on the track and is drawn a little heavier, so with the glow the highlight reads as
                    // light spilling off the surface. Confined to the track's own width it stayed a faint
                    // unevenness in the border at a glance.
                    inset: lineWidth / 2
                )
                .stroke(
                    color.opacity(Self.brightness(at: Self.segmentCount - 1 - index)),
                    style: StrokeStyle(lineWidth: lineWidth + 1, lineCap: .round)
                )
            }
        }
        // Softens the seams between segments, which are otherwise visible as faint beads along the tail on a
        // long border — a segment count fine enough to hide them on a full-width card would be several times
        // what a list row should be paying per frame. Kept under a point so the head stays a crisp core.
        .blur(radius: 0.6)
        .shadow(color: color.opacity(0.35), radius: 2.5)
    }

    /// Squared falloff: the head stays clearly the brightest point instead of the tail reading as a uniform
    /// ring of light that happens to have a gap in it.
    private static func brightness(at index: Int) -> Double {
        let position = 1 - Double(index) / Double(segmentCount)
        return position * position
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius, style: cornerStyle)
    }
}

/// One link of `RunningBorderSweep`'s comet: the slice of a rounded-rectangle border running from `phase` to
/// `phase + length`, measured as a fraction of the perimeter and wrapping at the seam.
private struct RunningSweepSegment: Shape {
    var phase: Double
    let length: Double
    let cornerRadius: CGFloat
    let cornerStyle: RoundedCornerStyle
    let inset: CGFloat

    /// The phase comes directly from the animation timeline. The wrap from 1 back to 0 lands on the same point
    /// of the border, so no persisted animation state is needed.
    var animatableData: Double {
        get { phase }
        set { phase = newValue }
    }

    func path(in rect: CGRect) -> Path {
        // Inset shrinks the radius alongside the rect, or the trimmed slice rides a contour that is no longer
        // parallel to the border it is meant to be lighting.
        let border = RoundedRectangle(
            cornerRadius: max(0, cornerRadius - inset),
            style: cornerStyle
        )
        .path(in: rect.insetBy(dx: inset, dy: inset))

        let start = (phase.truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1)
        let end = start + length
        var path = border.trimmedPath(from: start, to: min(end, 1))
        if end > 1 {
            path.addPath(border.trimmedPath(from: 0, to: end - 1))
        }
        return path
    }
}

extension View {
    func sophiaFormButtonBorder() -> some View {
        buttonBorderShape(.roundedRectangle(radius: SophiaTheme.formButtonCornerRadius))
    }

    func sophiaFieldSurface(cornerRadius: CGFloat = 12, focused: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return background(focused ? SophiaTheme.surface : SophiaTheme.fieldFill, in: shape)
            .overlay {
                shape.strokeBorder(focused ? SophiaTheme.accentDeep : SophiaTheme.fieldBorder)
                    .allowsHitTesting(false)
            }
    }

    func sophiaSheet<SheetContent: View>(
        isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping () -> SheetContent
    ) -> some View {
        sheet(isPresented: isPresented, onDismiss: onDismiss) {
            content().modifier(SophiaSheetSizingModifier())
        }
    }

    func sophiaSheet<Item: Identifiable, SheetContent: View>(
        item: Binding<Item?>, onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping (Item) -> SheetContent
    ) -> some View {
        sheet(item: item, onDismiss: onDismiss) { item in
            content(item).modifier(SophiaSheetSizingModifier())
        }
    }

    func sophiaSheetStyle(onSwipeBack: (() -> Void)? = nil) -> some View {
        modifier(SophiaSheetStyleModifier(onSwipeBack: onSwipeBack))
    }

    func sophiaResizableSheetStyle(onSwipeBack: (() -> Void)? = nil) -> some View {
        toolbarBackground(SophiaTheme.canvas, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle(onSwipeBack: onSwipeBack)
    }

    func sophiaCenteredDialog(maxWidth: CGFloat = 780, maxHeight: CGFloat = 720) -> some View {
        let size = UIDevice.current.userInterfaceIdiom == .pad
            ? SophiaIPadDialogSizing.size
            : CGSize(width: maxWidth, height: maxHeight)
        return GeometryReader { geometry in
            let width = min(size.width, max(0, geometry.size.width - 24))
            let height = min(size.height, max(0, geometry.size.height - 24))
            self.frame(width: width, height: height)
                .background(SophiaTheme.canvas)
                .clipShape(.rect(cornerRadius: 18))
                .shadow(color: SophiaTheme.dialogBackdrop, radius: 20, y: 8)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .presentationBackground(SophiaTheme.dialogBackdrop)
    }

    func sophiaSheetRoot(_ title: Text, onDismiss: @escaping () -> Void) -> some View {
        accessibilityAction(.escape) { onDismiss() }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(title)
    }

    /// Keeps navigation titles on the same typeface and size as the dashboard's
    /// agent title while retaining a real navigation title for accessibility.
    func sophiaNavigationTitle(_ title: String) -> some View {
        sophiaNavigationTitle(Text(LocalizedStringKey(title)))
    }

    func sophiaNavigationTitle(_ title: Text, accessibilityIdentifier: String? = nil) -> some View {
        sophiaNavigationTitle(title, accessibilityIdentifier: accessibilityIdentifier) {
            title.accessibilityAddTraits(.isHeader)
        }
    }

    func sophiaNavigationTitle<Label: View>(
        _ title: Text,
        accessibilityIdentifier: String? = nil,
        @ViewBuilder label: () -> Label
    ) -> some View {
        modifier(SophiaNavigationTitleModifier(title: title, accessibilityIdentifier: accessibilityIdentifier, label: label()))
    }

    func sophiaPlainNavigationBackButton(usesSystemSwipeBack: Bool = true, isEnabled: Bool = true) -> some View {
        modifier(SophiaPlainNavigationBackButtonModifier(usesSystemSwipeBack: usesSystemSwipeBack, isEnabled: isEnabled))
    }

    func sophiaRecordListStyle(cornerRadius: CGFloat = 14) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        return background(SophiaTheme.surface, in: shape)
            .clipShape(shape)
            .overlay { shape.strokeBorder(SophiaTheme.divider).allowsHitTesting(false) }
    }
}

struct SophiaPrimaryFormButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let tone: SophiaConfirmationTone = configuration.role == .destructive ? .destructive : .standard
        return configuration.label
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(isEnabled ? tone.actionForeground : SophiaTheme.secondaryText)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: 48)
            .background(isEnabled ? tone.actionColor : SophiaTheme.elevated,
                        in: .rect(cornerRadius: SophiaTheme.formButtonCornerRadius))
            .opacity(configuration.isPressed ? 0.8 : 1)
            .contentShape(Rectangle())
    }
}

private struct SophiaNavigationTitleModifier<Label: View>: ViewModifier {
    let title: Text
    let accessibilityIdentifier: String?
    let label: Label

    func body(content: Content) -> some View {
        content
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    label
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .frame(minWidth: 0, maxWidth: .infinity)
                        .clipped()
                        .accessibilityIdentifier(accessibilityIdentifier ?? "", isEnabled: accessibilityIdentifier != nil)
                }
            }
    }
}

private struct SophiaPlainNavigationBackButtonModifier: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    let usesSystemSwipeBack: Bool
    let isEnabled: Bool

    func body(content: Content) -> some View {
        content
            .navigationBarBackButtonHidden(true)
            .background {
                if usesSystemSwipeBack {
                    SophiaNavigationSwipeBackEnabler(isEnabled: isEnabled)
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.left")
                            .font(.sophia(.regular, weight: .semibold))
                    }
                    .disabled(!isEnabled)
                    .accessibilityLabel("返回")
                }
                .sharedBackgroundVisibility(.hidden)
            }
    }
}

enum SophiaConfirmationTone: Equatable {
    case standard, warning, destructive, upgrade, uninstall

    var color: Color {
        switch self {
        case .standard: SophiaTheme.accentDeep
        case .warning: SophiaTheme.warning
        case .destructive: SophiaTheme.failed
        case .upgrade: SophiaTheme.upgradeAction
        case .uninstall: SophiaTheme.uninstallAction
        }
    }

    var actionColor: Color { self == .warning ? SophiaTheme.accentDeep : color }

    var actionForeground: Color {
        switch self {
        case .standard, .warning: SophiaTheme.onAccent
        case .destructive: SophiaTheme.onDanger
        case .upgrade: SophiaTheme.onUpgradeAction
        case .uninstall: SophiaTheme.onUninstallAction
        }
    }

    var isDestructive: Bool { self == .destructive || self == .uninstall }
}

struct SophiaConfirmationPanel<Message: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: Text
    let confirmTitle: Text
    var cancelTitle = Text("取消")
    var tone: SophiaConfirmationTone = .standard
    var notice: Text?
    var confirmIdentifier = "confirmation-confirm"
    var cancelIdentifier = "confirmation-cancel"
    var busy = false
    var confirmDisabled = false
    let onCancel: () -> Void
    let onConfirm: () -> Void
    @ViewBuilder let message: () -> Message

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Image(systemName: tone == .warning || tone.isDestructive ? "exclamationmark.triangle" : "checkmark")
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(tone.color)
                        .frame(width: 40, height: 40)
                        .background(tone.color.opacity(0.12), in: .rect(cornerRadius: 12))
                        .accessibilityHidden(true)
                    title
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .accessibilityAddTraits(.isHeader)
                    message()
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                    if let notice {
                        notice
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(SophiaTheme.warning.opacity(0.12), in: .rect(cornerRadius: 10))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 24)
                .padding(.top, 24)
                .padding(.bottom, 20)
            }
            Divider().overlay(SophiaTheme.divider)
            actions
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .background(SophiaTheme.elevated.opacity(0.45))
        }
        .background(SophiaTheme.surface)
    }

    private var actions: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            Button(role: .cancel, action: onCancel) {
                actionLabel(cancelTitle, color: SophiaTheme.primaryText, background: SophiaTheme.surface)
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(SophiaTheme.divider).allowsHitTesting(false) }
            }
            .disabled(busy)
            .accessibilityIdentifier(cancelIdentifier)

            Button(role: tone.isDestructive ? .destructive : nil, action: onConfirm) {
                actionLabel(confirmTitle, color: tone.actionForeground, background: tone.actionColor)
            }
            .disabled(busy || confirmDisabled)
            .opacity(busy || confirmDisabled ? 0.55 : 1)
            .accessibilityIdentifier(confirmIdentifier)
        }
        .font(.sophia(.control, weight: .semibold))
        .buttonStyle(.plain)
    }

    private func actionLabel(_ label: Text, color: Color, background: Color) -> some View {
        label
            .foregroundStyle(color)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(background, in: .rect(cornerRadius: 12))
            .contentShape(Rectangle())
    }
}

private struct SophiaConfirmationModifier<Message: View>: ViewModifier {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Binding var isPresented: Bool
    let title: LocalizedStringKey
    let confirmTitle: LocalizedStringKey
    let tone: SophiaConfirmationTone
    let notice: LocalizedStringKey?
    let identifier: String
    let onConfirm: () -> Void
    let message: Message
    @State private var confirmedAction: (() -> Void)?

    func body(content: Content) -> some View {
        content.sophiaSheet(isPresented: $isPresented, onDismiss: {
            let action = confirmedAction
            confirmedAction = nil
            action?()
        }) {
            SophiaConfirmationPanel(
                title: Text(title), confirmTitle: Text(confirmTitle), tone: tone, notice: notice.map { Text($0) },
                confirmIdentifier: "\(identifier)-confirm", cancelIdentifier: "\(identifier)-cancel",
                onCancel: { isPresented = false },
                onConfirm: {
                    confirmedAction = onConfirm
                    isPresented = false
                }
            ) { message }
            .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.height(290), .large])
            .sophiaSheetStyle()
        }
    }
}

extension View {
    func sophiaConfirmation<Message: View>(
        _ title: LocalizedStringKey, isPresented: Binding<Bool>, confirmTitle: LocalizedStringKey,
        tone: SophiaConfirmationTone = .standard, notice: LocalizedStringKey? = nil, identifier: String = "confirmation",
        onConfirm: @escaping () -> Void, @ViewBuilder message: () -> Message
    ) -> some View {
        modifier(SophiaConfirmationModifier(
            isPresented: isPresented, title: title, confirmTitle: confirmTitle, tone: tone,
            notice: notice, identifier: identifier, onConfirm: onConfirm, message: message()
        ))
    }

    func sophiaConfirmation<Item, Message: View>(
        _ title: LocalizedStringKey, isPresented: Binding<Bool>, presenting item: Item?,
        confirmTitle: LocalizedStringKey, tone: SophiaConfirmationTone = .standard, identifier: String = "confirmation",
        onConfirm: @escaping (Item) -> Void, @ViewBuilder message: (Item) -> Message
    ) -> some View {
        sophiaConfirmation(title, isPresented: isPresented, confirmTitle: confirmTitle, tone: tone, identifier: identifier,
                           onConfirm: { if let item { onConfirm(item) } }) {
            if let item { message(item) }
        }
    }
}

private struct SophiaIPadDialogSizing: PresentationSizing, CustomPresentationDetent {
    static let size = CGSize(width: 800, height: 660)

    func proposedSize(for root: PresentationSizingRoot, context: PresentationSizingContext) -> ProposedViewSize {
        ProposedViewSize(width: Self.size.width, height: Self.size.height)
    }

    static func height(in context: Context) -> CGFloat? {
        min(size.height, context.maxDetentValue)
    }
}

private struct SophiaSheetSizingModifier: ViewModifier {
    func body(content: Content) -> some View {
        if UIDevice.current.userInterfaceIdiom == .pad {
            content
                .presentationSizing(SophiaIPadDialogSizing())
                .presentationDetents([.custom(SophiaIPadDialogSizing.self)])
        } else {
            content
        }
    }
}

private struct SophiaSheetStyleModifier: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    var onSwipeBack: (() -> Void)?

    func body(content: Content) -> some View {
        content
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
            .presentationBackground(SophiaTheme.canvas)
            .background(SophiaSheetSwipeBackInstaller(onSwipeBack: onSwipeBack ?? { dismiss() }))
    }
}

private struct SophiaSheetSwipeBackInstaller: UIViewControllerRepresentable {
    let onSwipeBack: () -> Void

    func makeUIViewController(context: Context) -> ResolverViewController {
        ResolverViewController(onSwipeBack: onSwipeBack)
    }

    func updateUIViewController(_ uiViewController: ResolverViewController, context: Context) {
        uiViewController.onSwipeBack = onSwipeBack
        uiViewController.installGestureRecognizerIfPossible()
    }

    static func dismantleUIViewController(_ uiViewController: ResolverViewController, coordinator: Void) {
        uiViewController.removeGestureRecognizer()
    }

    final class ResolverViewController: UIViewController, UIGestureRecognizerDelegate {
        fileprivate var onSwipeBack: () -> Void
        private weak var gestureContainer: UIView?
        private lazy var gestureRecognizer: UIScreenEdgePanGestureRecognizer = {
            let recognizer = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleSwipeBack(_:)))
            recognizer.edges = .left
            recognizer.delegate = self
            return recognizer
        }()

        init(onSwipeBack: @escaping () -> Void) {
            self.onSwipeBack = onSwipeBack
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func didMove(toParent parent: UIViewController?) {
            super.didMove(toParent: parent)
            installGestureRecognizerIfPossible()
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            installGestureRecognizerIfPossible()
        }

        fileprivate func installGestureRecognizerIfPossible() {
            var containerController: UIViewController = self
            while let parent = containerController.parent {
                containerController = parent
            }
            let container = containerController.view
            guard gestureContainer !== container else { return }
            removeGestureRecognizer()
            container?.addGestureRecognizer(gestureRecognizer)
            gestureContainer = container
        }

        fileprivate func removeGestureRecognizer() {
            gestureContainer?.removeGestureRecognizer(gestureRecognizer)
            gestureContainer = nil
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let gestureRecognizer = gestureRecognizer as? UIScreenEdgePanGestureRecognizer else {
                return false
            }
            let velocity = gestureRecognizer.velocity(in: gestureRecognizer.view)
            return velocity.x > abs(velocity.y)
        }

        @objc private func handleSwipeBack(_ gestureRecognizer: UIScreenEdgePanGestureRecognizer) {
            guard gestureRecognizer.state == .ended else { return }
            let translation = gestureRecognizer.translation(in: gestureRecognizer.view)
            let velocity = gestureRecognizer.velocity(in: gestureRecognizer.view)
            guard translation.x >= 72 || velocity.x >= 700 else { return }
            onSwipeBack()
        }
    }
}

private struct SophiaNavigationSwipeBackEnabler: UIViewControllerRepresentable {
    let isEnabled: Bool

    func makeUIViewController(context: Context) -> ResolverViewController {
        let controller = ResolverViewController()
        controller.isEnabled = isEnabled
        return controller
    }

    func updateUIViewController(_ uiViewController: ResolverViewController, context: Context) {
        uiViewController.isEnabled = isEnabled
        uiViewController.enableSwipeBackIfPossible()
    }

    final class ResolverViewController: UIViewController {
        var isEnabled = true

        override func didMove(toParent parent: UIViewController?) {
            super.didMove(toParent: parent)
            enableSwipeBackIfPossible()
        }

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            enableSwipeBackIfPossible()
        }

        fileprivate func enableSwipeBackIfPossible() {
            guard let navigationController,
                  let gestureRecognizer = navigationController.interactivePopGestureRecognizer else {
                return
            }
            gestureRecognizer.delegate = SophiaNavigationSwipeBackGestureDelegate.shared
            gestureRecognizer.isEnabled = isEnabled && navigationController.viewControllers.count > 1
        }
    }
}

private final class SophiaNavigationSwipeBackGestureDelegate: NSObject, UIGestureRecognizerDelegate {
    static let shared = SophiaNavigationSwipeBackGestureDelegate()

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let navigationController = gestureRecognizer.view?.next as? UINavigationController else {
            return false
        }
        return navigationController.viewControllers.count > 1
            && navigationController.transitionCoordinator == nil
    }
}

/// 收起键盘：卡片式表单里点击输入控件以外的任意位置都调用它。
@MainActor
func sophiaDismissKeyboard() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}

enum HomeActionLabelStyle {
    case iconOnly, stacked, sidebar
}

extension EnvironmentValues {
    @Entry var homeActionLabelStyle = HomeActionLabelStyle.iconOnly
}

struct ToolbarActionLabel: View {
    @Environment(\.homeActionLabelStyle) private var style
    let icon: String
    let caption: LocalizedStringKey?
    var width: CGFloat = 44
    var iconColor = SophiaTheme.accent

    @ViewBuilder
    var body: some View {
        if style == .sidebar, let caption {
            HStack(spacing: 10) {
                iconImage.frame(width: 24)
                Text(caption)
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(2)
            }
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(.hoverEffect, .rect(cornerRadius: 8))
            .contentShape(Rectangle())
            .hoverEffect(.highlight)
        } else {
            VStack(spacing: 3) {
                iconImage
                if style == .stacked, let caption {
                    Text(caption)
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .frame(minWidth: width, minHeight: 44)
            .contentShape(Rectangle())
        }
    }

    private var iconImage: some View {
        Image(systemName: icon)
            .font(.sophia(.regular, weight: .semibold))
            .foregroundStyle(iconColor)
    }
}

@MainActor
func toolbarButton(
    _ title: LocalizedStringKey,
    icon: String,
    identifier: String,
    caption: LocalizedStringKey? = nil,
    iconColor: Color = SophiaTheme.accent,
    action: @escaping () -> Void
) -> some View {
    Button(action: action) {
        ToolbarActionLabel(icon: icon, caption: caption, iconColor: iconColor)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(title))
    .accessibilityIdentifier(identifier)
}

struct HomeActionBar<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        WrappingHStack(spacing: 0, rowAlignment: .center, distributeEvenly: true) {
            content
        }
        .environment(\.homeActionLabelStyle, .stacked)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.bottom, 4)
        .background {
            // Treat the gutters as their own tap target so that UIKit does not
            // expand the outermost shortcut into the keyboard dismissal area.
            SophiaTheme.canvas
                .contentShape(Rectangle())
                .onTapGesture { sophiaDismissKeyboard() }
                .accessibilityHidden(true)
        }
        .overlay(alignment: .bottom) { Divider().overlay(SophiaTheme.divider).allowsHitTesting(false) }
    }
}

/// 宽度不够就折行的横向排布。聊天页输入框页脚、统计页元信息和选择弹窗的用量角标共用它。
struct WrappingHStack: Layout {
    enum RowAlignment: Equatable {
        case top
        case center
    }

    let spacing: CGFloat
    var rowSpacing: CGFloat? = nil
    var rowAlignment: RowAlignment = .top
    var distributeEvenly = false
    var alignLastItemToTrailing = false

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        let maxWidth = proposal.width ?? .greatestFiniteMagnitude
        let result = layout(subviews: subviews, maxWidth: maxWidth)
        return CGSize(width: distributeEvenly ? proposal.width ?? result.width : result.width, height: result.height)
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        let result = layout(subviews: subviews, maxWidth: bounds.width)
        for item in result.items {
            subviews[item.index].place(
                at: CGPoint(x: bounds.minX + item.origin.x, y: bounds.minY + item.origin.y),
                anchor: .topLeading,
                proposal: ProposedViewSize(item.size)
            )
        }
    }

    private func layout(subviews: Subviews, maxWidth: CGFloat) -> (items: [Item], width: CGFloat, height: CGFloat) {
        var items: [Item] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var rowStartIndex = 0
        var usedWidth: CGFloat = 0

        for index in subviews.indices {
            var size = subviews[index].sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
            size.width = min(size.width, maxWidth)
            if x > 0, x + size.width > maxWidth {
                alignRowItems(&items, from: rowStartIndex, rowHeight: rowHeight, maxWidth: maxWidth)
                x = 0
                y += rowHeight + (rowSpacing ?? spacing)
                rowHeight = 0
                rowStartIndex = items.count
            }
            items.append(Item(index: index, origin: CGPoint(x: x, y: y), size: size))
            usedWidth = max(usedWidth, x + size.width)
            rowHeight = max(rowHeight, size.height)
            x += size.width + spacing
        }
        alignRowItems(&items, from: rowStartIndex, rowHeight: rowHeight, maxWidth: maxWidth)
        if alignLastItemToTrailing && items.count - rowStartIndex == 1 {
            items[rowStartIndex].origin.x = maxWidth - items[rowStartIndex].size.width
        }
        return (items, usedWidth, items.isEmpty ? 0 : y + rowHeight)
    }

    private func alignRowItems(_ items: inout [Item], from startIndex: Int, rowHeight: CGFloat, maxWidth: CGFloat) {
        guard let last = items.last else { return }
        let count = items.count - startIndex
        let space = max(0, maxWidth - last.origin.x - last.size.width)
        let gap = distributeEvenly && count > 1 ? space / CGFloat(count - 1) : 0
        for index in startIndex..<items.count {
            items[index].origin.x += gap * CGFloat(index - startIndex)
            if rowAlignment == .center {
                items[index].origin.y += (rowHeight - items[index].size.height) / 2
            }
        }
    }

    private struct Item {
        let index: Int
        var origin: CGPoint
        let size: CGSize
    }
}

/// 一枚用量角标：`label` 是短前缀（窗口长度、通道名、套餐名），`items` 是一个或多个数值。
/// 带 `percent` 的数值按用量压力着色，不带的（版本、套餐、计数）保持中性色。
///
/// 角标之所以不再拼成一条长文本：AI 提供商行的可用宽度只够十来个字，命令和版本号先占满之后，
/// 最该被看到的百分比反而被裁掉。拆成若干枚定宽很小的角标后可以自动折行，一个数字都不丢。
struct SophiaUsageBadge: Identifiable, Equatable, Sendable {
    struct Item: Equatable, Sendable {
        let text: String
        /// 0–100 的已用占比。为空表示这个数值没有“压力”语义。
        let percent: Double?

        init(_ text: String, percent: Double? = nil) {
            self.text = text
            self.percent = percent
        }
    }

    let id: String
    let label: String?
    let items: [Item]

    init(id: String, label: String? = nil, items: [Item]) {
        self.id = id
        self.label = label
        self.items = items
    }

    init(id: String, label: String? = nil, text: String, percent: Double? = nil) {
        self.init(id: id, label: label, items: [Item(text, percent: percent)])
    }

    /// 无障碍朗读用的纯文本。
    var accessibilityText: String {
        ([label] + items.map(\.text)).compactMap { $0 }.joined(separator: " ")
    }
}

/// 用量角标行：宽度不够时自动折行，永远不裁剪内容。
struct SophiaUsageBadgeRow: View {
    let badges: [SophiaUsageBadge]
    /// 聊天页整体小一号，其余页面用全局梯。
    var scale: SophiaTypeScale = .app
    var spacing: CGFloat = 5

    var body: some View {
        WrappingHStack(spacing: spacing, rowAlignment: .center) {
            ForEach(badges) { badge in
                HStack(spacing: 4) {
                    if let label = badge.label, !label.isEmpty {
                        Text(label)
                            .font(font(weight: .medium))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    ForEach(Array(badge.items.enumerated()), id: \.offset) { _, item in
                        Text(item.text)
                            .font(font(weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(color(item.percent))
                    }
                }
                .lineLimit(1)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(SophiaTheme.elevated, in: Capsule())
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(badge.accessibilityText)
            }
        }
    }

    private func font(weight: UIFont.Weight) -> Font {
        switch scale {
        case .app: .sophia(.compact, weight: weight)
        case .chat: .chat(.compact, weight: weight)
        }
    }

    /// 用量配色与聊天页用量条、统计页额度条保持同一套阈值。
    private func color(_ percent: Double?) -> Color {
        guard let percent else { return SophiaTheme.primaryText }
        if percent >= 80 { return SophiaTheme.failed }
        if percent >= 50 { return SophiaTheme.warning }
        return SophiaTheme.success
    }
}

struct SophiaStatusIndicator: View {
    let text: String
    let tint: Color

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(tint)
                .frame(width: 5, height: 5)
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(.sophia(.compact, weight: .medium))
        }
        .foregroundStyle(tint)
    }
}

/// 标准“选一个”弹窗里的一行。`disabled` 用于当前不可选、但仍需要让用户看到的选项。
struct SophiaChoice: Identifiable {
    let id: String
    let title: String
    let detail: String?
    let status: SophiaStatusIndicator?
    /// 补充信息（如 AI 提供商的版本号），与 `detail` 在同一条副标题中显示。
    /// 内容由调用方拼好并本地化，弹窗不再二次查表。
    let footnote: String?
    /// `footnote` 承载的是失败原因，按警示色渲染。
    let footnoteIsFailure: Bool
    /// 额度类信息（百分比、金额、计数）。单独占一行并自动折行，不和副标题抢那一行的宽度。
    let badges: [SophiaUsageBadge]
    /// `footnote` 背后的完整错误原文。非空时行尾出现警示按钮，点开原样展示、可复制。
    let footnoteDetail: String?
    /// 重新读取 `footnote` 的动作。非空时行尾出现刷新按钮，供读取失败后重试。
    let footnoteRetry: (() -> Void)?
    let disabled: Bool
    let tint: Color?
    let systemImage: String?
    let group: String?

    init(
        id: String,
        title: String,
        detail: String? = nil,
        status: SophiaStatusIndicator? = nil,
        footnote: String? = nil,
        footnoteIsFailure: Bool = false,
        badges: [SophiaUsageBadge] = [],
        footnoteDetail: String? = nil,
        footnoteRetry: (() -> Void)? = nil,
        disabled: Bool = false,
        tint: Color? = nil,
        systemImage: String? = nil,
        group: String? = nil
    ) {
        self.id = id
        self.title = title
        self.detail = detail
        self.status = status
        self.footnote = footnote
        self.footnoteIsFailure = footnoteIsFailure
        self.badges = badges
        self.footnoteDetail = footnoteDetail
        self.footnoteRetry = footnoteRetry
        self.disabled = disabled
        self.tint = tint
        self.systemImage = systemImage
        self.group = group
    }
}

/// 全局统一的“选一个”弹窗，样式、布局与间距跟随首页“任务操作”弹窗。
struct SophiaChoiceSheet: View {
    struct Section {
        let title: String?
        let choices: [SophiaChoice]
        var accessibilityPrefix: String? = nil
    }

    struct RowAction {
        let icon: String
        let label: String
        let identifier: String
        let perform: () -> Void
    }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let title: String
    let choices: [SophiaChoice]
    private let sections: [Section]
    @Binding var selection: String
    let accessibilityPrefix: String
    let statusMessage: String?
    let dismissOnSelection: Bool
    let header: AnyView?
    let choicesDisabled: Bool
    let doneIdentifier: String?
    let footer: String?
    let showsTrailingSelection: Bool
    let rowAction: ((SophiaChoice, String) -> RowAction?)?

    /// 行内 `footnote` 对应的完整错误。用弹窗内的二级 sheet 展示，
    /// 避免和根视图的错误 sheet 抢同一个 presentation。
    @State private var footnoteError: PresentedError?

    init(
        title: String,
        choices: [SophiaChoice] = [],
        sections: [Section] = [],
        selection: Binding<String>,
        accessibilityPrefix: String,
        statusMessage: String? = nil,
        dismissOnSelection: Bool = true,
        header: AnyView? = nil,
        choicesDisabled: Bool = false,
        doneIdentifier: String? = nil,
        footer: String? = nil,
        showsTrailingSelection: Bool = false,
        rowAction: ((SophiaChoice, String) -> RowAction?)? = nil
    ) {
        self.title = title
        self.choices = choices
        self.sections = sections
        _selection = selection
        self.accessibilityPrefix = accessibilityPrefix
        self.statusMessage = statusMessage
        self.dismissOnSelection = dismissOnSelection
        self.header = header
        self.choicesDisabled = choicesDisabled
        self.doneIdentifier = doneIdentifier
        self.footer = footer
        self.showsTrailingSelection = showsTrailingSelection
        self.rowAction = rowAction
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !dynamicTypeSize.isAccessibilitySize {
                    header.padding(.horizontal, 20)
                }
                ScrollView {
                    VStack(spacing: 0) {
                        if dynamicTypeSize.isAccessibilitySize { header }
                        VStack(alignment: .leading, spacing: 12) {
                            if let statusMessage {
                                Text(statusMessage.localizedForApp)
                                    .font(.sophia(.detail))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                    .padding(.horizontal, 4)
                            }
                            if !sections.isEmpty {
                                ForEach(sections.indices, id: \.self) { index in
                                    let section = sections[index]
                                    choiceGroup(section.choices, title: section.title?.localizedForApp,
                                                prefix: section.accessibilityPrefix ?? accessibilityPrefix)
                                }
                            } else if !choices.isEmpty {
                                choiceGroup(choices)
                            }
                            if let footer {
                                Text(footer.localizedForApp)
                                    .font(.sophia(.detail))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                    .padding(.horizontal, 4)
                            }
                        }
                        .padding(.top, 8)
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 24)
                }
                .id(accessibilityPrefix)
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(title)
            .toolbar {
                if let doneIdentifier {
                    ToolbarItem(placement: .topBarTrailing) {
                        toolbarButton("完成", icon: "checkmark", identifier: doneIdentifier) { dismiss() }
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
        }
        .sophiaSheet(item: $footnoteError) { error in
            ErrorDetailView(error: error)
        }
    }

    @ViewBuilder
    private func choiceGroup(_ groupChoices: [SophiaChoice], title: String? = nil, prefix: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title {
                Text(title)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .padding(.horizontal, 4)
                    .accessibilityAddTraits(.isHeader)
            }

            LazyVStack(spacing: 0) {
                ForEach(Array(groupChoices.enumerated()), id: \.element.id) { index, choice in
                    choiceRow(choice, prefix: prefix ?? accessibilityPrefix)
                    if index < groupChoices.count - 1 {
                        Divider()
                            .overlay(SophiaTheme.divider)
                            .padding(.leading, showsTrailingSelection ? 14 : 54)
                            .padding(.trailing, showsTrailingSelection ? 14 : 0)
                    }
                }
            }
            .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(SophiaTheme.divider.opacity(0.8), lineWidth: 1)
            }
        }
    }

    private func choiceRow(_ choice: SophiaChoice, prefix: String) -> some View {
        let selected = choice.id == selection
        let detail = resolvedDetail(choice)
        let footnote = resolvedFootnote(choice)
        let title = Text(choice.title.localizedForApp)
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(SophiaTheme.primaryText)
        // 选中按钮和错误入口必须是兄弟节点：嵌在 Button label 里的按钮收不到点击。
        return HStack(spacing: 0) {
            let button = Button {
                selection = choice.id
                if dismissOnSelection { dismiss() }
            } label: {
                HStack(spacing: 12) {
                    if let systemImage = choice.systemImage {
                        Image(systemName: systemImage)
                            .font(.sophia(.regular, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .frame(width: 32, height: 32)
                            .background(selected ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated,
                                        in: RoundedRectangle(cornerRadius: 8))
                            .accessibilityHidden(true)
                    } else {
                        let selectedIcon = showsTrailingSelection ? "checkmark.circle" : "checkmark.circle.fill"
                        Image(systemName: selected ? selectedIcon : "circle")
                            .font(.sophia(.regular, weight: .semibold))
                            .foregroundStyle(
                                showsTrailingSelection ? SophiaTheme.accentDeep
                                    : selected ? SophiaTheme.accent : choice.tint ?? SophiaTheme.secondaryText
                            )
                            .frame(width: 28)
                            .accessibilityHidden(true)
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        if let status = choice.status {
                            WrappingHStack(spacing: 8, rowSpacing: 3, rowAlignment: .center) {
                                title
                                status
                            }
                        } else {
                            title
                        }
                        if detail != nil || footnote != nil {
                            HStack(spacing: 4) {
                                if let detail {
                                    Text(detail)
                                        .font(.sophia(.detail))
                                        .foregroundStyle(SophiaTheme.secondaryText)
                                }
                                if detail != nil, footnote != nil {
                                    Text("·")
                                        .font(.sophia(.compact))
                                        .foregroundStyle(SophiaTheme.secondaryText.opacity(0.78))
                                }
                                if let footnote {
                                    Text(footnote)
                                        .font(.sophia(.compact, design: .monospaced))
                                        .foregroundStyle(
                                            choice.footnoteIsFailure
                                                ? SophiaTheme.failed
                                                : SophiaTheme.secondaryText.opacity(0.78)
                                        )
                                }
                            }
                            .lineLimit(detailLineLimit(for: choice))
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if !choice.badges.isEmpty {
                            SophiaUsageBadgeRow(badges: choice.badges)
                                .padding(.top, 5)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // 额度角标可能折成多行，始终按内容的完整高度撑开选项行。
                    .fixedSize(horizontal: false, vertical: true)

                    if choice.systemImage != nil && !showsTrailingSelection {
                        Image(systemName: "checkmark")
                            .font(.sophia(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .opacity(selected ? 1 : 0)
                            .accessibilityHidden(true)
                    } else if !showsTrailingSelection {
                        Spacer(minLength: 8)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(minHeight: 60)
                .contentShape(Rectangle())
            }
            button
            .buttonStyle(.plain)
            .opacity(choice.disabled ? 0.45 : 1)
            .disabled(choice.disabled || choicesDisabled)
            .accessibilityLabel(choiceLabel(choice))
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityHint(dismissOnSelection ? "选择此项并关闭弹窗".localizedForApp : "")
            .accessibilityIdentifier("\(prefix)-\(choice.id)")

            if let action = rowAction?(choice, prefix) {
                Button(action: action.perform) {
                    Image(systemName: action.icon)
                        .font(.sophia(.control, weight: .medium))
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(choice.disabled || choicesDisabled)
                .accessibilityLabel(action.label)
                .accessibilityIdentifier(action.identifier)
            }

            if showsTrailingSelection {
                Image(systemName: "checkmark")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .opacity(selected ? 1 : 0)
                    .padding(.trailing, 14)
                    .accessibilityHidden(true)
            }

            if let footnoteDetail = choice.footnoteDetail?.trimmingCharacters(in: .whitespacesAndNewlines),
               !footnoteDetail.isEmpty {
                Button {
                    footnoteError = PresentedError(
                        title: choice.title.localizedForApp,
                        detail: footnoteDetail
                    )
                } label: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.failed)
                        .frame(width: 30, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                // 重试按钮在更外侧时由它负责右边距，避免两颗按钮之间被撑开。
                .padding(.trailing, choice.footnoteRetry == nil ? 8 : 0)
                .accessibilityLabel("查看错误详情".localizedForApp)
                // 故意不带 accessibilityPrefix：按前缀枚举选项的 UI 测试不该把它当成一行选项。
                .accessibilityIdentifier("quartet-choice-error-\(prefix)-\(choice.id)")
            }

            if let retry = choice.footnoteRetry {
                Button {
                    retry()
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accent)
                        .frame(width: 30, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, 8)
                .accessibilityLabel("重试".localizedForApp)
                .accessibilityIdentifier("quartet-choice-retry-\(prefix)-\(choice.id)")
            }
        }
    }

    private func detailLineLimit(for choice: SophiaChoice) -> Int? {
        if dynamicTypeSize.isAccessibilitySize { return nil }
        return choice.status == nil ? 1 : 2
    }

    /// 和主标题一字不差的副标题没有信息量，直接不显示。
    private func resolvedDetail(_ choice: SophiaChoice) -> String? {
        guard let detail = choice.detail?.trimmingCharacters(in: .whitespacesAndNewlines),
              !detail.isEmpty else { return nil }
        let localized = detail.localizedForApp
        let title = choice.title.localizedForApp.trimmingCharacters(in: .whitespacesAndNewlines)
        return localized.trimmingCharacters(in: .whitespacesAndNewlines) == title ? nil : localized
    }

    private func resolvedFootnote(_ choice: SophiaChoice) -> String? {
        guard let footnote = choice.footnote?.trimmingCharacters(in: .whitespacesAndNewlines),
              !footnote.isEmpty else { return nil }
        return footnote
    }

    private func choiceLabel(_ choice: SophiaChoice) -> String {
        let badges = choice.badges.map(\.accessibilityText).joined(separator: ", ")
        return [choice.title.localizedForApp, choice.status?.text, resolvedDetail(choice), choice.footnote, badges]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }
}

struct AttachmentSourcePopover: View {
    let onPhotoLibrary: () -> Void
    let onCamera: () -> Void
    let onFile: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("添加附件")
                    .font(.sophia(.regular, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                Text("从相册、相机或系统文件中添加图片。")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 0) {
                actionRow(
                    title: "相册",
                    detail: "从照片图库中选择",
                    systemImage: "photo.on.rectangle.angled",
                    action: onPhotoLibrary
                )

                Divider()
                    .overlay(SophiaTheme.divider)
                    .padding(.leading, 52)

                actionRow(
                    title: "相机",
                    detail: "拍摄一张新照片",
                    systemImage: "camera.fill",
                    action: onCamera
                )

                Divider()
                    .overlay(SophiaTheme.divider)
                    .padding(.leading, 52)

                actionRow(
                    title: "文件",
                    detail: "选择要上传的文件",
                    systemImage: "folder.fill",
                    action: onFile
                )
            }
            .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .padding(16)
        .frame(width: 286)
        .background(SophiaTheme.surface)
        .presentationCompactAdaptation(.popover)
        .presentationBackground(SophiaTheme.surface)
    }

    private func actionRow(
        title: String,
        detail: String,
        systemImage: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: systemImage)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accent)
                    .frame(width: 34, height: 34)
                    .background(SophiaTheme.accent.opacity(0.12), in: Circle())

                VStack(alignment: .leading, spacing: 2) {
                    Text(title.localizedForApp)
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                    Text(detail.localizedForApp)
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }

                Spacer(minLength: 8)

                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 58)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title.localizedForApp)
        .accessibilityHint(detail.localizedForApp)
    }
}
