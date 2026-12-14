import CoveKit
import SwiftUI

/// You in the current domain (components §16): a circle with the name's first letter in white on one of eight
/// colors picked from the name. No status dot. The letter is drawn in proportion to the circle, like a picture.
struct AvatarView: View {
    let account: DomainProfile
    var preview = false
    private var name: String { account.name }
    private var photo: Data? { preview ? account.preview ?? account.photo : account.photo }
    var size: CGFloat = CoveTheme.Size.avatar

    var body: some View {
        Circle()
            .fill(CoveTheme.Colors.avatar(ProfileRules.avatarColor(name)))
            .frame(width: size, height: size)
            .overlay {
                if let photo, let image = UIImage(data: photo) {
                    Image(uiImage: image).resizable().scaledToFill().clipShape(Circle())
                } else {
                    Text(verbatim: ProfileRules.initialOf(name))
                        .font(.system(size: size * AvatarLetter.scale, weight: .semibold))  // design-lint: allow H5
                        .foregroundStyle(CoveTheme.Colors.avatarFg)
                }
            }
            .accessibilityHidden(true)
    }
}

/// The letter's size against the circle (28 → subheadline 15, 80 → largeTitle about 34 per components §16).
private enum AvatarLetter {
    static let scale: CGFloat = 0.5
}
