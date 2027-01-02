import SwiftUI
import UIKit

struct PresentedError: Identifiable {
    let id = UUID()
    let title: String
    let detail: String
}

struct SophiaErrorRow: View {
    @Environment(\.locale) private var locale
    let title: String
    var preview: String? = nil
    let identifier: String
    let action: () -> Void

    var body: some View {
        let label = Text(verbatim: title.localized(in: locale))
        let previewLine = String(preview?.prefix(240) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .prefix(while: { !$0.isNewline })
        let previewText = Text(verbatim: String(previewLine))
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)

        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.failed)
                    .frame(minWidth: 28, minHeight: 28)
                    .background(SophiaTheme.failed.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    label
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    if !previewLine.isEmpty {
                        previewText
                            .font(.sophia(.compact))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityHidden(true)
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(minHeight: 44)
            .background(SophiaTheme.surface, in: shape)
            .overlay { shape.strokeBorder(SophiaTheme.failed.opacity(0.22)).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(previewText)
        .accessibilityHint(Text("查看错误详情"))
        .accessibilityIdentifier(identifier)
    }
}

struct ErrorDetailView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var copied = false
    let error: PresentedError
    var footer: AnyView? = nil

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: error.detail)
                        .font(.sophia(.detail, design: .monospaced))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineSpacing(3)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .sophiaRecordListStyle()
                        .accessibilityIdentifier("error-detail-text")
                    footer
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .sophiaSheetRoot(Text(verbatim: error.title.localized(in: locale))) { dismiss() }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        UIPasteboard.general.string = error.detail
                        copied = true
                    } label: {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: (copied ? "已复制" : "复制完整错误").localized(in: locale)))
                    .accessibilityIdentifier("error-detail-copy")
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .sophiaResizableSheetStyle { dismiss() }
    }
}
