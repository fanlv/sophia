import SwiftUI
import UIKit

enum TerminalTarget {
    case job(id: String, environmentID: String? = nil)
    case agent(id: String, environmentID: String, workdir: String? = nil)

    @MainActor
    func pageURL(baseURL: URL) throws -> URL {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        var query = [
            URLQueryItem(name: "view", value: "terminal"),
            URLQueryItem(name: "embedded", value: "1"),
            URLQueryItem(name: "fontSize", value: String(Double(SophiaTypeface.uiFont(.detail, design: .monospaced).pointSize))),
            URLQueryItem(name: "lang", value: AppLanguage.currentLocale.language.languageCode?.identifier ?? "en")
        ]
        if UIAccessibility.isVoiceOverRunning {
            query.append(URLQueryItem(name: "screenReader", value: "1"))
        }
        let environmentID: String?
        switch self {
        case let .job(id, targetEnvironmentID):
            query.append(URLQueryItem(name: "jobId", value: id))
            environmentID = targetEnvironmentID
        case let .agent(id, targetEnvironmentID, workdir):
            query.append(URLQueryItem(name: "agentId", value: id))
            environmentID = targetEnvironmentID
            if let workdir { query.append(URLQueryItem(name: "workdir", value: workdir)) }
        }
        if let environmentID, !environmentID.isEmpty {
            query.append(URLQueryItem(name: "environmentId", value: environmentID))
        }
        if components?.path.isEmpty == true { components?.path = "/" }
        components?.queryItems = query
        let encodedQuery = components?.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        components?.percentEncodedQuery = encodedQuery
        guard let url = components?.url else {
            throw APIError(summary: "无法打开终端", detail: baseURL.absoluteString)
        }
        return url
    }
}

struct TerminalToolbarButton: View {
    @EnvironmentObject private var model: AppModel
    @State private var presentsTerminal = false

    let target: TerminalTarget
    let identifier: String

    var body: some View {
        if model.can("terminal.open") {
            Button {
                presentsTerminal = true
            } label: {
                Image(systemName: "terminal")
                    .font(.sophia(.regular, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accent)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("打开终端".localizedForApp)
            .accessibilityIdentifier(identifier)
            .fullScreenCover(isPresented: $presentsTerminal) {
                TerminalView(target: target)
            }
        }
    }
}

struct TerminalView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var url: URL?
    @State private var error: PresentedError?
    @State private var failed = false

    let target: TerminalTarget

    var body: some View {
        NavigationStack {
            Group {
                if let url, !failed {
                    SophiaWebView(url: url, terminalSession: true, onError: present)
                } else if failed {
                    ContentUnavailableView("无法打开终端".localizedForApp, systemImage: "terminal")
                } else {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("终端".localizedForApp)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭".localizedForApp) { dismiss() }
                        .accessibilityIdentifier("terminal-close")
                }
                .sharedBackgroundVisibility(.hidden)
            }
            .sheet(item: $error) { error in
                ErrorDetailView(error: error)
            }
        }
        .sophiaCenteredDialog(onSwipeToDismiss: { dismiss() })
        .task {
            do {
                let client = try model.apiClient()
                _ = try await client.currentUser()
                guard !Task.isCancelled else { return }
                url = try target.pageURL(baseURL: client.baseURL)
            } catch {
                guard !Task.isCancelled else { return }
                present(error)
            }
        }
        .onChange(of: model.connectionRevision) { _, _ in dismiss() }
    }

    private func present(_ caught: Error) {
        failed = true
        if let failure = caught as? APIError {
            error = PresentedError(title: failure.summary.localizedForApp, detail: failure.detail)
        } else {
            error = PresentedError(title: "无法打开终端".localizedForApp, detail: String(reflecting: caught))
        }
    }
}
