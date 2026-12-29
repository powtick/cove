import CoveKit
import SwiftUI

/// Both editors push a native form. The only submit action stays above the keyboard.
struct RegistrationPage<Fields: View>: View {
    let domain: DomainModel
    let title: String
    let canSave: Bool
    @Binding var issue: ModelServiceIssue?
    let deletion: RegistrationDeletion?
    let submit: () async throws -> Void
    @ViewBuilder let fields: () -> Fields

    @Environment(\.dismiss) private var dismiss
    @State private var submitting = false
    @State private var confirming = false

    var body: some View {
        let disabled = !domain.isReachable || submitting || !canSave || issue == .changed || issue == .nameTaken
        Form {
            fields()
            if let deletion {
                Section {
                    Button(deletion.label, role: .destructive) { confirming = true }
                        .buttonStyle(.coveTintedRow)
                        .disabled(issue == .changed)
                        .alert(deletion.question, isPresented: $confirming) {
                            Button("Delete", role: .destructive) { run(deletion.remove) }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text(verbatim: deletion.consequence)
                        }
                }
            }
        }
        .disabled(!domain.isReachable || submitting)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel") { dismiss() }.disabled(submitting)
            }
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: CoveTheme.Space.s1) {
                if issue == .changed {
                    RegistrationError("This item changed. Reopen it to continue.")
                } else if issue == .unavailable {
                    RegistrationError("Couldn’t update model services. Try again.")
                }
                Button {
                    run(submit)
                } label: {
                    Group {
                        if submitting {
                            ProgressView().tint(CoveTheme.Colors.onAccent)
                        } else if deletion == nil {
                            Text("Add")
                        } else {
                            Text("Save")
                        }
                    }
                    .font(CoveTheme.Typography.subheadlineSemibold)
                    .foregroundStyle(CoveTheme.Colors.onAccent)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                    .background(CoveTheme.Colors.accent, in: Capsule())
                }
                .buttonStyle(.covePill)
                .disabled(disabled)
                .opacity(disabled ? CoveTheme.Opacity.disabled : 1)
            }
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.vertical, CoveTheme.Space.s1)
            .background(.bar)
        }
    }

    private func run(_ operation: @escaping () async throws -> Void) {
        guard domain.isReachable, !submitting, issue != .changed else { return }
        submitting = true
        issue = nil
        Task {
            defer { submitting = false }
            do {
                try await operation()
                dismiss()
            } catch {
                issue = error as? ModelServiceIssue ?? .unavailable
            }
        }
    }
}

struct RegistrationDeletion {
    let label: LocalizedStringKey
    let question: LocalizedStringKey
    let consequence: String
    let remove: () async throws -> Void
}

struct RegistrationError: View {
    let text: LocalizedStringKey
    init(_ text: LocalizedStringKey) { self.text = text }

    var body: some View {
        Text(text)
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.err)
            .fixedSize(horizontal: false, vertical: true)
    }
}

extension View {
    func registrationField(invalid: Bool) -> some View {
        padding(.horizontal, CoveTheme.Space.tight)
            .frame(minHeight: CoveTheme.Size.hit)
            .overlay {
                if invalid {
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.field)
                        .strokeBorder(CoveTheme.Colors.err, lineWidth: CoveTheme.Size.stroke)
                        .allowsHitTesting(false)
                }
            }
    }
}

struct NativeConfigEditor: View {
    let label: LocalizedStringKey
    let example: String
    @Binding var text: String
    let issue: ModelServiceIssue?

    var body: some View {
        let invalid = issue == .invalidConfig || issue == .invalidKey
        Section {
            ZStack(alignment: .topLeading) {
                Text(verbatim: example)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .padding(.horizontal, CoveTheme.Space.tight)
                    .padding(.vertical, CoveTheme.Space.s1)
                    .opacity(text.isEmpty ? 1 : 0)
                    .accessibilityHidden(true)
                TextEditor(text: $text)
                    .scrollContentBackground(.hidden)
                    .keyboardType(.asciiCapable)
                    .writingToolsBehavior(.disabled)
                    .privacySensitive()
                    .accessibilityLabel(label)
            }
            .font(CoveTheme.Typography.code)
            .frame(minHeight: CoveTheme.Size.composer)
            .registrationField(invalid: invalid)
        } header: {
            Text(label).textCase(nil)
        } footer: {
            if issue == .invalidConfig {
                RegistrationError("Couldn't read this config")
            } else if issue == .invalidKey {
                RegistrationError("The key isn't valid")
            }
        }
    }
}
