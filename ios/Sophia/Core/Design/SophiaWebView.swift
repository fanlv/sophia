import SwiftUI
import UIKit
import WebKit

struct SophiaWebView: UIViewRepresentable {
    enum FilePreviewMessage {
        case layout(compact: Bool, url: URL?)
        case download(path: String, url: URL)
    }

    private static let filePreviewHandlerNames = ["sophiaFilePreview", "sophiaScopedFilePreview"]

    let url: URL
    var terminalSession = false
    var allowsElementFullscreen = false
    var onFilePreviewMessage: (@MainActor (FilePreviewMessage) -> Void)? = nil
    let onError: (APIError) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(terminalSession: terminalSession, onFilePreviewMessage: onFilePreviewMessage, onError: onError)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = terminalSession ? .nonPersistent() : .default()
        configuration.preferences.isElementFullscreenEnabled = allowsElementFullscreen
        if onFilePreviewMessage != nil {
            for name in Self.filePreviewHandlerNames {
                configuration.userContentController.add(context.coordinator, name: name)
            }
        }
        let webView: WKWebView
        if terminalSession {
            webView = TerminalInputWebView(frame: .zero, configuration: configuration)
            webView.isOpaque = false
            webView.underPageBackgroundColor = UIColor(SophiaTheme.canvas)
            webView.scrollView.contentInsetAdjustmentBehavior = .never
            webView.accessibilityIdentifier = "terminal-web-view"
        } else {
            webView = WKWebView(frame: .zero, configuration: configuration)
        }
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = !terminalSession
        context.coordinator.loadIfNeeded(url, in: webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onError = onError
        context.coordinator.onFilePreviewMessage = onFilePreviewMessage
        context.coordinator.loadIfNeeded(url, in: webView)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.invalidate()
        for name in Self.filePreviewHandlerNames {
            webView.configuration.userContentController.removeScriptMessageHandler(forName: name)
        }
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.stopLoading()
        if coordinator.terminalSession {
            webView.loadHTMLString("", baseURL: nil)
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let terminalSession: Bool
        var onFilePreviewMessage: (@MainActor (FilePreviewMessage) -> Void)?
        var onError: (APIError) -> Void
        private var requestedURL: URL?

        init(
            terminalSession: Bool,
            onFilePreviewMessage: (@MainActor (FilePreviewMessage) -> Void)?,
            onError: @escaping (APIError) -> Void
        ) {
            self.terminalSession = terminalSession
            self.onFilePreviewMessage = onFilePreviewMessage
            self.onError = onError
        }

        func invalidate() {
            requestedURL = nil
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let frameURL = message.frameInfo.request.url, isFilePreview(frameURL),
                  let body = message.body as? [String: Any] else { return }
            let url = (body["url"] as? String).flatMap { URL(string: $0) } ?? frameURL
            guard isFilePreview(url) else { return }
            if let compact = body["compact"] as? Bool {
                onFilePreviewMessage?(.layout(compact: compact, url: url))
            } else if let path = body["download"] as? String, path.hasPrefix("/") {
                onFilePreviewMessage?(.download(path: path, url: url))
            }
        }

        private func isFilePreview(_ url: URL?) -> Bool {
            guard let url, let requestedURL, url.scheme == requestedURL.scheme,
                  url.host?.lowercased() == requestedURL.host?.lowercased(),
                  let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
            let defaultPort = url.scheme == "https" ? 443 : 80
            return (url.port ?? defaultPort) == (requestedURL.port ?? defaultPort)
                && components.queryItems?.contains { $0.name == "view" && $0.value == "file-preview" } == true
        }

        func loadIfNeeded(_ url: URL, in webView: WKWebView) {
            guard requestedURL != url else { return }
            requestedURL = url
            let cookies = HTTPCookieStorage.shared.cookies(for: url) ?? []
            install(cookies, at: 0, into: webView.configuration.websiteDataStore.httpCookieStore) { [weak self, weak webView] in
                guard self?.requestedURL == url else { return }
                webView?.load(URLRequest(url: url))
            }
        }

        private func install(
            _ cookies: [HTTPCookie],
            at index: Int,
            into store: WKHTTPCookieStore,
            completion: @escaping () -> Void
        ) {
            guard index < cookies.count else {
                completion()
                return
            }
            store.setCookie(cookies[index]) { [weak self] in
                self?.install(cookies, at: index + 1, into: store, completion: completion)
            }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if !terminalSession, navigationAction.targetFrame == nil {
                webView.load(navigationAction.request)
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction
        ) async -> WKNavigationActionPolicy {
            if terminalSession {
                guard navigationAction.targetFrame?.isMainFrame == true,
                      navigationAction.request.url == requestedURL else { return .cancel }
                return .allow
            }
            guard let destinationURL = navigationAction.request.url else { return .allow }

            // WKWebView 会在初始化、历史返回和销毁期间使用内部空白页。
            // 这不是用户点击的外部链接，不应触发协议拦截提示。
            if destinationURL.absoluteString.caseInsensitiveCompare("about:blank") == .orderedSame {
                return .cancel
            }

            // HTML 文件预览通过 iframe srcdoc 渲染，WebKit 会把该子 frame
            // 的内部地址表示为 about:srcdoc。只允许子 frame 使用它，顶层页面
            // 仍然只能加载 http/https。
            if destinationURL.absoluteString.caseInsensitiveCompare("about:srcdoc") == .orderedSame,
               navigationAction.targetFrame?.isMainFrame == false {
                return .allow
            }

            if let scheme = destinationURL.scheme?.lowercased(),
               ["http", "https"].contains(scheme) {
                return .allow
            }

            onError(APIError(
                summary: "链接已拦截",
                detail: "WebView 仅允许打开 http/https 链接。\n当前链接：\n\(destinationURL.absoluteString)"
            ))
            return .cancel
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(error, url: webView.url ?? requestedURL)
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            if !isFilePreview(webView.url) {
                onFilePreviewMessage?(.layout(compact: false, url: nil))
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            report(error, url: webView.url ?? requestedURL)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard terminalSession, let requestedURL else { return }
            onError(APIError(
                summary: "网页加载失败",
                detail: "GET \(requestedURL.absoluteString)\n\nWebKit content process terminated."
            ))
        }

        private func report(_ error: Error, url: URL?) {
            let nsError = error as NSError
            guard nsError.code != NSURLErrorCancelled else { return }
            onError(APIError(
                summary: "网页加载失败",
                detail: "GET \(url?.absoluteString ?? "<empty>")\n\n错误：\n\(String(reflecting: error))\n\nNSError：\nDomain=\(nsError.domain)\nCode=\(nsError.code)\nDescription=\(nsError.localizedDescription)\nUserInfo=\(nsError.userInfo)"
            ))
        }
    }
}

final class TerminalInputWebView: WKWebView {}
