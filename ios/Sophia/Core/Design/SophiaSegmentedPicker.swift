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
            }
        }
        .sophiaSegmentedTrack()
    }

    private func button(for option: Option, stacked: Bool) -> some View {
        let selected = selection == option.id
        return Button {
            selection = option.id
        } label: {
            option.title
                .font(.sophia(.detail, weight: selected ? .semibold : .regular))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: !stacked, vertical: true)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(SophiaSegmentButtonStyle(isSelected: selected))
        .disabled(option.isDisabled)
        .accessibilityValue(option.accessibilityValue)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(option.identifier)
    }
}

struct SophiaSegmentButtonStyle: ButtonStyle {
    let isSelected: Bool

    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(isSelected ? SophiaTheme.primaryText : SophiaTheme.secondaryText)
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(minWidth: 44, minHeight: 44)
            .background {
                if isSelected {
                    RoundedRectangle(cornerRadius: 9)
                        .fill(SophiaTheme.segmentedSelection)
                        .shadow(color: SophiaTheme.segmentedSelectionShadow, radius: 2, y: 1)
                        .padding(.horizontal, 3)
                        .padding(.vertical, 5)
                }
            }
            .opacity(isEnabled ? 1 : 0.55)
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(Rectangle())
    }
}

extension View {
    func sophiaSegmentedTrack() -> some View {
        background {
            RoundedRectangle(cornerRadius: 12)
                .fill(SophiaTheme.segmentedTrack)
                .padding(.vertical, 2)
        }
    }
}
