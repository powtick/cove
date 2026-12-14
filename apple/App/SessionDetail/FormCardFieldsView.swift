import CoveKit
import SwiftUI

/// Numbered selection row shared across Question, Permission, Plan, and Form cards (components §8“Numbered rows”): on
/// touch no wash until pressed or chosen, the arrow always there, the chosen row's number inverted.
struct CardNumberedRow: View {
    let number: Int
    let label: String
    let description: String?
    let recommended: Bool
    let selected: Bool
    let action: () -> Void
    @ScaledMetric(relativeTo: .footnote) private var indexSize = CoveTheme.Size.index

    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Text("\(number)")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .monospacedDigit()
                    .foregroundStyle(selected ? CoveTheme.Colors.onAccent : CoveTheme.Colors.text2)
                    .frame(width: indexSize, height: indexSize)
                    .background(
                        selected ? CoveTheme.Colors.accent : CoveTheme.Colors.fill2,
                        in: RoundedRectangle(cornerRadius: CoveTheme.Radius.index)
                    )

                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.tight) {
                    Text(labelAndDescription)
                        .fixedSize(horizontal: false, vertical: true)
                    if recommended {
                        PlaceTagView(text: String(localized: "Recommended"))
                    }
                }

                Spacer(minLength: CoveTheme.Space.tight)

                Image(systemName: "arrow.right")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .padding(.horizontal, CoveTheme.Space.s1)
            .padding(.vertical, CoveTheme.Space.tight)
            .frame(minHeight: CoveTheme.Size.askRow)
            .background(
                selected ? CoveTheme.Colors.sel : .clear,
                in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
            )
        }
        .buttonStyle(.cove)
    }

    /// The option, then the agent's note on the same line in `text3`; on touch neither is cut short.
    private var labelAndDescription: AttributedString {
        var text = AttributedString(label)
        text.font = CoveTheme.Typography.subheadline
        text.foregroundColor = CoveTheme.Colors.text
        if let description, !description.isEmpty {
            var note = AttributedString("  " + description)
            note.font = CoveTheme.Typography.footnote
            note.foregroundColor = CoveTheme.Colors.text3
            text.append(note)
        }
        return text
    }
}

/// Dynamic form fields body for Form interaction cards (`design/components.md` §8, `FormValidation`).
struct FormCardFieldsView: View {
    let title: String
    let fields: [FormFieldDescriptor]
    @Binding var values: [String: FormFieldValue]
    let editingChanged: (Bool) -> Void
    @FocusState private var focused: String?

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s2) {
            if !title.isEmpty {
                Text(title)
                    .font(CoveTheme.Typography.subheadlineSemibold)
                    .foregroundStyle(CoveTheme.Colors.text)
            }
            ForEach(fields) { field in
                fieldRow(field)
            }
        }.onChange(of: focused) { _, id in editingChanged(id != nil) }
    }

    @ViewBuilder
    private func fieldRow(_ field: FormFieldDescriptor) -> some View {
        let currentValue = values[field.id] ?? field.defaultValue
        let fieldError = FormValidation.error(for: field, value: currentValue)

        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            if field.kind == .boolean {
                let boolBinding = Binding<Bool>(
                    get: {
                        if case .bool(let flag) = values[field.id] ?? field.defaultValue { return flag }
                        return false
                    },
                    set: { values[field.id] = .bool($0) }
                )
                Toggle(field.label, isOn: boolBinding)
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text)
            } else {
                HStack(spacing: CoveTheme.Space.tight) {
                    Text(field.label)
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                    if !field.required {
                        Text("Optional")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                }

                if let desc = field.description, !desc.isEmpty {
                    Text(desc)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }

                switch field.kind {
                case .choice:
                    let picked: String = {
                        if case .text(let s) = currentValue { return s }
                        return ""
                    }()
                    VStack(spacing: CoveTheme.Space.tight) {
                        ForEach(field.choices) { choice in
                            FormOption(label: choice.label, multiple: false, selected: picked == choice.value) {
                                values[field.id] = .text(choice.value)
                            }
                        }
                    }

                case .multiChoice:
                    let picked: [String] = {
                        if case .multiChoice(let list) = currentValue { return list }
                        return []
                    }()
                    VStack(spacing: CoveTheme.Space.tight) {
                        ForEach(field.choices) { choice in
                            FormOption(label: choice.label, multiple: true, selected: picked.contains(choice.value)) {
                                var next = picked
                                if let pos = next.firstIndex(of: choice.value) {
                                    next.remove(at: pos)
                                } else {
                                    next.append(choice.value)
                                }
                                values[field.id] = .multiChoice(next)
                            }
                        }
                    }

                case .string, .number, .integer:
                    let textBinding = Binding<String>(
                        get: {
                            if case .text(let s) = values[field.id] ?? field.defaultValue { return s }
                            return ""
                        },
                        set: { values[field.id] = .text($0) }
                    )
                    Group {
                        if field.secret {
                            SecureField("", text: textBinding)
                        } else {
                            TextField("", text: textBinding)
                                .keyboardType(
                                    field.kind == .integer
                                        ? .numberPad
                                        : (field.kind == .number ? .decimalPad : .default)
                                )
                        }
                    }
                    .focused($focused, equals: field.id)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .padding(.horizontal, CoveTheme.Space.s1Half)
                    .frame(minHeight: CoveTheme.Size.field)
                    .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.field))
                    .overlay {
                        RoundedRectangle(cornerRadius: CoveTheme.Radius.field)
                            .strokeBorder(
                                focused == field.id ? CoveTheme.Colors.ring : .clear,
                                lineWidth: CoveTheme.Size.stroke
                            )
                    }
                    .accessibilityLabel(field.label)

                case .boolean:
                    EmptyView()
                }

                if let fieldError {
                    Text(CoveCopy.formError(fieldError))
                        .font(CoveTheme.Typography.footnote)
                        // motion: Error appearing
                        .foregroundStyle(CoveTheme.Colors.err).transition(.opacity)
                }
            }
        }.errorMotion(fieldError != nil)
    }
}

private struct FormOption: View {
    let label: String
    let multiple: Bool
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(
                    systemName: multiple
                        ? (selected ? "checkmark.square.fill" : "square") : (selected ? "circle.fill" : "circle")
                )
                .foregroundStyle(selected ? CoveTheme.Colors.accent : CoveTheme.Colors.text3)
                Text(label).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .font(CoveTheme.Typography.subheadline)
            .padding(.horizontal, CoveTheme.Space.s1)
            .frame(minHeight: CoveTheme.Size.hit)
            .background(
                selected ? CoveTheme.Colors.sel : .clear, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
            )
            .contentShape(Rectangle())
        }.buttonStyle(.cove)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
