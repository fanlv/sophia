import SwiftUI

struct ConnectionView: View {
    @EnvironmentObject private var model: AppModel
    @State private var revealsPassword = false
    @State private var confirmsHTTP = false
    @State private var showsServerSwitcher = false

    private var usesPlainHTTP: Bool {
        URLComponents(string: model.serverAddress.trimmingCharacters(in: .whitespacesAndNewlines))?.scheme?.lowercased() == "http"
    }

    private var showsSignIn: Bool {
        model.loginVerification == nil && model.loginRecoveryCodes.isEmpty && !model.requiresPasswordChange
    }

    var body: some View {
        ZStack {
            SophiaTheme.canvas.ignoresSafeArea()
            Circle()
                .fill(SophiaTheme.accent.opacity(0.10))
                .frame(width: 320, height: 320)
                .blur(radius: 80)
                .offset(x: 170, y: -300)
                .accessibilityHidden(true)
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Spacer(minLength: 24)
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(spacing: 14) {
                            MainAgentLogoView(size: 48)
                            if showsSignIn {
                                Text("SOPHIA / IOS")
                                    .font(.sophia(.compact, weight: .bold, design: .monospaced))
                                    .tracking(2.4)
                                    .foregroundStyle(SophiaTheme.accent)
                            }
                        }
                        if model.requiresPasswordChange {
                            TemporaryPasswordView()
                        } else if !model.loginRecoveryCodes.isEmpty {
                            LoginRecoveryCodesView()
                        } else if model.loginVerification != nil {
                            TwoStepVerificationView()
                        } else {
                            VStack(alignment: .leading, spacing: 24) {
                                introduction
                                connectionForm
                                boundaryNote
                            }
                        }
                    }
                    Spacer(minLength: 24)
                }
                .padding(.horizontal, 24)
                .frame(maxWidth: 620)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .sophiaConfirmation("使用未加密连接？", isPresented: $confirmsHTTP, confirmTitle: "继续连接",
                            tone: .warning, identifier: "connection-http", onConfirm: {
            Task { await model.connect() }
        }) {
            Text("HTTP 会让登录凭证和对话内容在局域网中以明文传输。只应连接你信任的网络。")
        }
        .sophiaSheet(isPresented: $showsServerSwitcher) {
            ServerSwitcherSheet { bookmark in
                Task { await model.switchServer(to: bookmark) }
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private var introduction: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("连接运行工作台")
                .font(.sophia(.display, weight: .bold, design: .rounded))
                .foregroundStyle(SophiaTheme.primaryText)
                .fixedSize(horizontal: false, vertical: true)
            Text("随时查看 Job、继续对话、处理等待中的工作流。")
                .font(.sophia(.regular))
                .foregroundStyle(SophiaTheme.secondaryText)
                .lineSpacing(4)
        }
    }

    private var connectionForm: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 8) {
                fieldLabel("服务地址", index: "01")
                TextField("https://sophia.example.com/", text: $model.serverAddress)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    .autocorrectionDisabled()
                    .font(.sophia(.regular, design: .monospaced))
                    .submitLabel(.next)
                    .accessibilityIdentifier("connection-server")
                    .padding(14)
                    .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))

                if !model.serverBookmarks.isEmpty {
                    Button { showsServerSwitcher = true } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "server.rack")
                            Text(AppLanguage.localizedFormat("已保存的服务器（%d）", model.serverBookmarks.count))
                            Image(systemName: "chevron.right")
                                .font(.sophia(.compact, weight: .bold))
                        }
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .frame(minHeight: 30)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("connection-saved-servers")
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                fieldLabel("用户名", index: "02")
                TextField(
                    "请输入用户名", text: $model.username,
                    prompt: Text("请输入用户名").foregroundColor(SophiaTheme.secondaryText)
                )
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.sophia(.regular, design: .monospaced))
                    .submitLabel(.next)
                    .accessibilityIdentifier("connection-username")
                    .padding(14)
                    .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
            }

            VStack(alignment: .leading, spacing: 8) {
                fieldLabel("密码", index: "03")
                HStack {
                    Group {
                        if revealsPassword {
                            TextField("请输入密码", text: $model.password, prompt: passwordPrompt)
                        } else {
                            SecureField("请输入密码", text: $model.password, prompt: passwordPrompt)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.sophia(.regular, design: .monospaced))
                    .submitLabel(.go)
                    .onSubmit(startConnection)
                    .accessibilityIdentifier("connection-password")

                    Button { revealsPassword.toggle() } label: {
                        Image(systemName: revealsPassword ? "eye.slash" : "eye")
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    .accessibilityLabel(revealsPassword ? "隐藏密码" : "显示密码")
                }
                .padding(14)
                .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
            }

            Button(action: startConnection) {
                HStack {
                    if model.phase == .connecting { ProgressView().tint(SophiaTheme.onAccent) }
                    Text(model.phase == .connecting ? "正在验证…" : "连接 Sophia")
                    Spacer()
                    Image(systemName: "arrow.up.right")
                }
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(SophiaTheme.onAccent)
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
                .frame(minHeight: 54)
                .background(SophiaTheme.accentDeep, in: RoundedRectangle(cornerRadius: 14))
            }
            .disabled(model.phase == .connecting || model.serverAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityIdentifier("connection-submit")
        }
        .padding(20)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(SophiaTheme.divider, lineWidth: 1))
    }

    private var passwordPrompt: Text {
        Text("请输入密码").foregroundColor(SophiaTheme.secondaryText)
    }

    private var boundaryNote: some View {
        Label("密码不会保存在设备上；登录状态由系统 Cookie 管理。应用不会在 iPhone 上运行 AI 提供商。", systemImage: "lock.shield")
            .font(.sophia(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
    }

    private func fieldLabel(_ text: String, index: String) -> some View {
        HStack(spacing: 8) {
            Text(index).font(.sophia(.compact, weight: .bold, design: .monospaced)).foregroundStyle(SophiaTheme.accent)
            Text(text.localizedForApp).font(.sophia(.control, weight: .semibold)).foregroundStyle(SophiaTheme.primaryText)
        }
    }

    private func startConnection() {
        if usesPlainHTTP {
            confirmsHTTP = true
        } else {
            Task { await model.connect() }
        }
    }
}

private struct TemporaryPasswordView: View {
    @EnvironmentObject private var model: AppModel
    @State private var current = ""
    @State private var newPassword = ""
    @State private var confirmation = ""
    @State private var submitting = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("修改临时密码")
                .font(.sophia(.large, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
            passwordField("当前密码", text: $current, identifier: "connection-current-password")
                .textContentType(.password)
            passwordField("新密码", text: $newPassword, identifier: "connection-new-password")
                .textContentType(.newPassword)
            passwordField("确认新密码", text: $confirmation, identifier: "connection-confirm-password")
                .textContentType(.newPassword)
            if !confirmation.isEmpty, confirmation != newPassword {
                Text("两次输入的新密码不一致。")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.failed)
            }
            Button {
                submitting = true
                Task {
                    await model.changeTemporaryPassword(current: current, new: newPassword)
                    current = ""
                    newPassword = ""
                    confirmation = ""
                    submitting = false
                }
            } label: {
                Text("保存并登录").frame(maxWidth: .infinity)
            }
            .buttonStyle(SophiaPrimaryFormButtonStyle())
            .disabled(current.isEmpty || newPassword.isEmpty || confirmation != newPassword)
            .accessibilityIdentifier("connection-save-password")
            Button("返回登录") {
                submitting = true
                Task {
                    await model.cancelTemporaryPasswordChange()
                    submitting = false
                }
            }
            .accessibilityIdentifier("connection-password-back")
        }
        .disabled(submitting)
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 20))
    }

    private func passwordField(_ title: LocalizedStringKey, text: Binding<String>, identifier: String) -> some View {
        SecureField(title, text: text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .font(.sophia(.regular, design: .monospaced))
            .padding(12)
            .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityIdentifier(identifier)
    }
}
