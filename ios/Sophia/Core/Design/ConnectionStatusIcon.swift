import SwiftUI

enum ConnectionStatus {
    case connecting
    case connected
    case failed

    init(_ state: AppModel.ConnectionState) {
        switch state.phase {
        case .booting, .connecting:
            self = .connecting
        case .connected:
            self = state.isReconnecting ? .failed : .connected
        case .disconnected:
            self = .failed
        }
    }

    var label: String {
        switch self {
        case .connecting: "正在连接".localizedForApp
        case .connected: "连接正常".localizedForApp
        case .failed: "连接失败".localizedForApp
        }
    }
}

struct ConnectionStatusIcon: View {
    @Environment(\.scenePhase) private var scenePhase

    let status: ConnectionStatus
    var size: CGFloat = 22

    private var color: Color {
        switch status {
        case .connected: SophiaTheme.success
        case .connecting: SophiaTheme.connecting
        case .failed: SophiaTheme.failed
        }
    }

    var body: some View {
        // Match the Web SVG's 24-point grid at every display size.
        let ring = Circle().inset(by: 2.5)
        ZStack {
            ring.stroke(lineWidth: 2)
                .opacity(status == .connecting ? 0.2 : 1)

            if status == .connecting {
                TimelineView(.animation(
                    minimumInterval: SophiaRunningMotion.minimumFrameInterval,
                    paused: scenePhase != .active
                )) { context in
                    ring.trim(from: 0, to: 1.0 / 3)
                        .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(360 * SophiaRunningMotion.sweepProgress(at: context.date)))
                }
            } else {
                mark.stroke(style: StrokeStyle(lineWidth: 2.25, lineCap: .round, lineJoin: .round))
                    .id(status)
                    .transition(.scale(scale: 0.75).combined(with: .opacity))
            }
        }
        .foregroundStyle(color)
        .animation(.timingCurve(0.2, 0.75, 0.25, 1, duration: 0.22), value: status)
        .frame(width: 24, height: 24)
        .scaleEffect(size / 24)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var mark: Path {
        Path { path in
            if status == .connected {
                path.move(to: CGPoint(x: 7.5, y: 12))
                path.addLine(to: CGPoint(x: 10.5, y: 15))
                path.addLine(to: CGPoint(x: 16.5, y: 9))
            } else {
                path.move(to: CGPoint(x: 9, y: 9))
                path.addLine(to: CGPoint(x: 15, y: 15))
                path.move(to: CGPoint(x: 15, y: 9))
                path.addLine(to: CGPoint(x: 9, y: 15))
            }
        }
    }
}
