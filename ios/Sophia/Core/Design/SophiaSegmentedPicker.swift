import SwiftUI

struct SophiaSegmentedPicker<Selection: Hashable>: View {
    struct Option: Identifiable {
        let id: Selection
        let title: Text
        let identifier: String
        let accessibilityValue: Text
        let isDisabled: Bool

        init(
            _ id: Selection,
            _ title: Text,
            identifier: String,
            accessibilityValue: Text = Text(verbatim: ""),
            isDisabled: Bool = false
        ) {
            self.id = id
            self.title = title
            self.identifier = identifier
            self.accessibilityValue = accessibilityValue
            self.isDisabled = isDisabled
        }
    }

    let title: Text
    @Binding var selection: Selection
    let options: [Option]

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isEnabled) private var isEnabled

    private let touchInset: CGFloat = 6
    private let outline = RoundedRectangle(cornerRadius: 8, style: .continuous)

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                segments(stacked: true)
            } else {
                ViewThatFits(in: .horizontal) {
                    segments(stacked: false)
                    segments(stacked: true)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(title)
    }

    private func segments(stacked: Bool) -> some View {
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            ForEach(options) { option in
                button(for: option, stacked: stacked)
                    .overlay(alignment: stacked ? .top : .leading) {
                        if option.id != options.first?.id {
                            Rectangle()
                                .fill(SophiaTheme.divider)
                                .frame(width: stacked ? nil : 1, height: stacked ? 1 : 16)
                                .padding(.horizontal, stacked ? 8 : 0)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
            }
        }
        .background {
            outline.fill(SophiaTheme.canvas)
                .padding(.vertical, touchInset)
        }
        .overlay {
            outline.strokeBorder(SophiaTheme.divider)
                .padding(.vertical, touchInset)
                .allowsHitTesting(false)
        }
    }

    private func button(for option: Option, stacked: Bool) -> some View {
        let selected = selection == option.id
        return Button {
            selection = option.id
        } label: {
            option.title
                .font(.sophia(.detail, weight: selected ? .semibold : .regular))
                .foregroundStyle(selected ? SophiaTheme.primaryText : SophiaTheme.secondaryText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: !stacked, vertical: true)
                .padding(.horizontal, 6)
                .padding(.vertical, 4)
                .frame(minWidth: 44, minHeight: 32)
                .frame(maxWidth: .infinity)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(SophiaTheme.elevated)
                            .padding(1)
                    }
                }
                .opacity(isEnabled && !option.isDisabled ? 1 : 0.55)
                .padding(.vertical, touchInset)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(option.isDisabled)
        .accessibilityValue(option.accessibilityValue)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(option.identifier)
    }
}
