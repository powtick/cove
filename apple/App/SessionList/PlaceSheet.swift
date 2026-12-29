import CoveKit
import SwiftUI

/// What a repository's or worktree's sheet is about.
struct PlaceDetails: Identifiable {
    let repo: NavRepo
    let branch: NavBranch?

    var id: String { branch.map { "b:\($0.id)" } ?? "g:\(repo.id)" }
    var isPrimary: Bool { branch?.primary ?? true }
    var title: String {
        let name = branch?.group.branch ?? repo.primaryBranch
        return [repo.group.repoName, name].compactMap { $0 }.joined(separator: " · ")
    }
    var path: String { branch?.path ?? repo.path }
}

/// The checkout, path and New Session action, plus Pin or Unpin and Remove Project for a repository (components §1).
struct PlaceSheet: View {
    let place: PlaceDetails
    let online: Bool
    let pinned: Bool
    let removing: Bool
    let newSession: () -> Void
    let togglePin: () -> Void
    let remove: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        Label(
                            place.isPrimary ? String(localized: "Main checkout") : String(localized: "Worktree"),
                            systemImage: place.isPrimary ? "folder" : "arrow.triangle.branch"
                        )
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        Text(verbatim: place.title)
                            .font(CoveTheme.Typography.headline)
                            .foregroundStyle(CoveTheme.Colors.text)
                        Text(verbatim: "\(place.repo.domainName) · \(place.repo.deviceName)")
                            .font(CoveTheme.Typography.subheadline)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        if !place.path.isEmpty {
                            Text(verbatim: place.path)
                                .font(CoveTheme.Typography.code)
                                .foregroundStyle(CoveTheme.Colors.text2)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.vertical, CoveTheme.Space.tight)
                }
                Section {
                    Button("New Session Here", systemImage: "square.and.pencil") {
                        dismiss()
                        newSession()
                    }
                    .buttonStyle(.coveTintedRow)
                    .disabled(!online)
                    if place.branch == nil {
                        Button(pinned ? "Unpin" : "Pin Repository", systemImage: pinned ? "pin.slash" : "pin") {
                            dismiss()
                            togglePin()
                        }
                        .buttonStyle(.coveTintedRow)
                    }
                }
                if place.branch == nil {
                    Section {
                        Button("Remove Project", systemImage: "trash", role: .destructive) {
                            dismiss()
                            remove()
                        }
                        .buttonStyle(.coveTintedRow)
                        .disabled(!online || place.repo.group.hasOpenSessions || removing)
                    }
                }
            }
            .navigationTitle(place.isPrimary ? String(localized: "Main checkout") : String(localized: "Worktree"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .buttonStyle(.coveCircle)
                    .accessibilityLabel("Close")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
