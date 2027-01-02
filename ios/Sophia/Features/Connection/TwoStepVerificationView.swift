import SwiftUI
import UIKit

struct TwoStepVerificationView: View {
    @EnvironmentObject private var model: AppModel
    @State private var code = ""
    @State private var usingRecoveryCode = false

    private var enrollment: TOTPEnrollment? { model.loginVerification?.enrollment }
    private var inProgress: Bool { model.phase == .connecting }
    private var enteringRecoveryCode: Bool { usingRecoveryCode && enrollment == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(enrollment == nil ? "两步验证" : "更换验证器")
                .font(.sophia(.large, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)

            if let enrollment {
                AuthenticatorSetupView(enrollment: enrollment)
            }
            if enteringRecoveryCode {
                SecureField("恢复码", text: $code)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .font(.sophia(.regular, design: .monospaced))
                    .padding(12)
                    .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier("connection-recovery-code")
                    .onSubmit(submit)
            } else {
                AuthenticatorCodeField(code: $code, identifier: "connection-totp-code")
                    .onSubmit(submit)
            }

            Button(action: submit) {
                Text(inProgress ? "正在验证…" : "验证")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(SophiaPrimaryFormButtonStyle())
            .disabled(inProgress || !canSubmit)
            .accessibilityIdentifier("connection-totp-verify")

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) { secondaryActions }
                    .fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 0) { secondaryActions }
            }
            .font(.sophia(.control, weight: .medium))
            .disabled(inProgress)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 20))
    }

    @ViewBuilder
    private var secondaryActions: some View {
        if enrollment == nil {
            Button {
                code = ""
                usingRecoveryCode.toggle()
            } label: {
                Text(enteringRecoveryCode ? "使用验证器" : "使用恢复码")
                    .frame(minHeight: 44)
            }
            .accessibilityIdentifier("connection-toggle-recovery")
        }
        Button { model.cancelLoginVerification() } label: {
            Text("返回登录").frame(minHeight: 44)
        }
        .accessibilityIdentifier("connection-totp-back")
    }

    private var canSubmit: Bool {
        enteringRecoveryCode ? !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : code.count == 6
    }

    private func submit() {
        guard !inProgress, canSubmit else { return }
        let value = code
        let recovery = enteringRecoveryCode
        code = ""
        Task { await model.connect(verificationCode: value, useRecoveryCode: recovery) }
    }
}

struct LoginRecoveryCodesView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("恢复码")
                .font(.sophia(.large, weight: .semibold))
            RecoveryCodesContent(codes: model.loginRecoveryCodes)
            Button { Task { await model.finishDisplayingLoginRecoveryCodes() } } label: {
                Text("完成")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(SophiaPrimaryFormButtonStyle())
            .accessibilityIdentifier("connection-recovery-done")
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 20))
    }
}

struct AccountSecurityView: View {
    @EnvironmentObject private var model: AppModel
    @State private var action: TOTPSettingsAction?

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                verificationStatus
                if model.totpEnabled {
                    actionDivider
                    actionRow(.replace, icon: "arrow.triangle.2.circlepath")
                    actionDivider
                    actionRow(.regenerate, icon: "key")
                    actionDivider
                    actionRow(.disable, icon: "lock.open")
                } else {
                    Button { action = .enable } label: {
                        Text(TOTPSettingsAction.enable.title.localizedForApp)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SophiaPrimaryFormButtonStyle())
                    .accessibilityIdentifier("settings-totp-enable")
                    .padding([.horizontal, .bottom], 16)
                }
            }
            .sophiaRecordListStyle()
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .background(SophiaTheme.canvas)
        .sophiaSheet(item: $action) { action in
            TOTPSettingsSheet(action: action)
                .sophiaSheetStyle()
        }
    }

    private var verificationStatus: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: model.totpEnabled ? "lock.shield.fill" : "lock.shield")
                .font(.sophia(.headline, weight: .semibold))
                .foregroundStyle(model.totpEnabled ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                .frame(minWidth: 36, minHeight: 36)
                .background(SophiaTheme.elevated, in: .rect(cornerRadius: 9))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 6) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        verificationTitle.fixedSize(horizontal: true, vertical: false)
                        Spacer(minLength: 0)
                        statusLabel.fixedSize(horizontal: true, vertical: false)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        verificationTitle
                        statusLabel
                    }
                }

                Text("开启后，登录时需要验证器动态码或恢复码。")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(16)
    }

    private var verificationTitle: some View {
        Text("两步验证")
            .font(.sophia(.headline, weight: .semibold))
            .foregroundStyle(SophiaTheme.primaryText)
            .accessibilityAddTraits(.isHeader)
    }

    private var statusLabel: some View {
        Label {
            Text(model.totpEnabled ? "已开启" : "未开启")
        } icon: {
            Image(systemName: model.totpEnabled ? "checkmark.circle.fill" : "minus.circle")
                .accessibilityHidden(true)
        }
        .font(.sophia(.detail, weight: .medium))
        .foregroundStyle(model.totpEnabled ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
        .accessibilityIdentifier("settings-totp-status")
    }

    private var actionDivider: some View {
        aiProviderSettingsDivider().padding(.leading, 64)
    }

    private func actionRow(_ action: TOTPSettingsAction, icon: String) -> some View {
        let destructive = action == .disable
        return Button(role: destructive ? .destructive : nil) { self.action = action } label: {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .foregroundStyle(destructive ? SophiaTheme.failed : SophiaTheme.accentDeep)
                    .frame(minWidth: 36)
                    .accessibilityHidden(true)
                Text(action.title.localizedForApp)
                    .foregroundStyle(destructive ? SophiaTheme.failed : SophiaTheme.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityHidden(true)
            }
            .font(.sophia(.control))
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("settings-totp-\(action.rawValue)")
    }
}

private enum TOTPSettingsAction: String, Identifiable {
    case enable, replace, regenerate, disable

    var id: Self { self }

    var title: String {
        switch self {
        case .enable: "开启两步验证"
        case .replace: "更换验证器"
        case .regenerate: "重新生成恢复码"
        case .disable: "关闭两步验证"
        }
    }
}

private struct TOTPSettingsSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var code = ""
    @State private var enrollment: TOTPEnrollment?
    @State private var recoveryCodes: [String] = []
    @State private var errorDetail: String?
    @State private var submitting = false
    let action: TOTPSettingsAction

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if !recoveryCodes.isEmpty {
                        RecoveryCodesContent(codes: recoveryCodes)
                    } else {
                        if let enrollment {
                            AuthenticatorSetupView(enrollment: enrollment)
                        } else {
                            Text(action == .regenerate ? "生成后，此前保存的恢复码会失效。" : "完成后，其他设备和 CLI 需要重新登录。")
                                .font(.sophia(.detail))
                                .foregroundStyle(SophiaTheme.secondaryText)
                            SecureField("当前密码", text: $password)
                                .textContentType(.password)
                                .font(.sophia(.regular))
                                .padding(12)
                                .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
                                .accessibilityIdentifier("settings-totp-password")
                        }
                        if enrollment != nil || action != .enable {
                            AuthenticatorCodeField(code: $code, identifier: "settings-totp-code")
                        }
                    }

                    if let errorDetail {
                        Text(verbatim: errorDetail)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .textSelection(.enabled)
                    }

                    Button(role: action == .disable ? .destructive : nil) {
                        Task { await submit() }
                    } label: {
                        Text(submitTitle.localizedForApp)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SophiaPrimaryFormButtonStyle())
                    .disabled(submitting || !canSubmit)
                    .accessibilityIdentifier("settings-totp-submit")
                }
                .padding(16)
                .frame(maxWidth: 480)
                .frame(maxWidth: .infinity)
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(recoveryCodes.isEmpty ? action.title : "恢复码")
        }
        .interactiveDismissDisabled(submitting)
    }

    private var submitTitle: String {
        if !recoveryCodes.isEmpty { return "完成" }
        if enrollment != nil { return "验证" }
        return action.title
    }

    private var canSubmit: Bool {
        if !recoveryCodes.isEmpty { return true }
        if enrollment != nil { return code.count == 6 }
        return !password.isEmpty && (action == .enable || code.count == 6)
    }

    private func submit() async {
        guard !submitting, canSubmit else { return }
        if !recoveryCodes.isEmpty {
            dismiss()
            return
        }
        submitting = true
        errorDetail = nil
        defer { submitting = false; code = "" }
        do {
            if let enrollment {
                recoveryCodes = try await model.confirmTOTPEnrollment(enrollment, code: code)
                self.enrollment = nil
            } else {
                let credentials = TOTPManageRequest(currentPassword: password, code: code)
                switch action {
                case .enable, .replace:
                    enrollment = try await model.beginTOTPEnrollment(credentials)
                case .regenerate:
                    recoveryCodes = try await model.regenerateTOTPRecoveryCodes(credentials)
                case .disable:
                    try await model.disableTOTP(credentials)
                    dismiss()
                }
            }
            password = ""
        } catch is CancellationError {
            return
        } catch {
            let failure = error as? APIError
            if failure?.httpStatusCode == 410 || failure?.httpStatusCode == 429 {
                enrollment = nil
                password = ""
            }
            errorDetail = failure?.detail ?? String(describing: error)
        }
    }
}

private struct AuthenticatorCodeField: View {
    @Binding var code: String
    let identifier: String

    var body: some View {
        TextField("6 位动态码", text: $code)
            .textContentType(.oneTimeCode)
            .keyboardType(.numberPad)
            .font(.sophia(.regular, design: .monospaced))
            .padding(12)
            .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityIdentifier(identifier)
            .onChange(of: code) { _, newValue in
                let digits = newValue.utf8.filter { (48...57).contains($0) }.prefix(6)
                let sanitized = String(decoding: digits, as: UTF8.self)
                if code != sanitized { code = sanitized }
            }
    }
}

private struct AuthenticatorSetupView: View {
    let enrollment: TOTPEnrollment
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("用验证器扫描二维码，或手动输入设置密钥。")
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
            if let image = UIImage(data: enrollment.qrPng) {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: 160, height: 160)
                    .accessibilityLabel("验证器设置二维码")
                    .frame(maxWidth: .infinity)
            }
            Text("设置密钥")
                .font(.sophia(.detail, weight: .semibold))
            Text(verbatim: enrollment.secret)
                .font(.sophia(.regular, design: .monospaced))
                .textSelection(.enabled)
                .accessibilityIdentifier("totp-setup-key")
            Button(copied ? "已复制" : "复制设置密钥") {
                copyTOTPSecret(enrollment.secret)
                copied = true
            }
            .frame(minHeight: 44)
            .accessibilityIdentifier("totp-copy-setup-key")
        }
    }
}

private struct RecoveryCodesContent: View {
    let codes: [String]
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("请离线保存这些恢复码。丢失验证器后，可使用一枚恢复码重新绑定。每枚只能使用一次。")
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
            ForEach(codes, id: \.self) { code in
                Text(verbatim: code)
                    .font(.sophia(.regular, design: .monospaced))
                    .textSelection(.enabled)
            }
            Button(copied ? "已复制" : "复制恢复码") {
                copyTOTPSecret(codes.joined(separator: "\n"))
                copied = true
            }
            .frame(minHeight: 44)
            .accessibilityIdentifier("totp-copy-recovery-codes")
        }
    }
}

@MainActor
private func copyTOTPSecret(_ text: String) {
    UIPasteboard.general.setItems(
        [["public.utf8-plain-text": text]],
        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(90)]
    )
}
