import CoveKit
import SwiftUI

/// A domain's round logo (foundations §Icons and marks); without one, the first character of its name on the
/// domain's own tint. A fine line inside the edge keeps a white logo round on a white ground.
struct DomainMark: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let size: CGFloat

    var body: some View {
        DomainFace(look: DomainLook(coordinator: coordinator, domain: domain), size: size)
            .accessibilityHidden(true)
            .loadsLogos(of: [domain], coordinator)
    }
}

extension View {
    /// Brings these domains' logos here: when one changes, and again once a hub that could not be asked is back.
    func loadsLogos(of domains: [DomainModel], _ coordinator: AppCoordinator) -> some View {
        task(id: domains.map { "\($0.domainInfo?.logo ?? "") \($0.isReachable)" }) {
            for domain in domains { await coordinator.loadDomainLogo(domainID: domain.id) }
        }
    }
}

/// Every domain at once: the first four, in the order joined. Two and three overlap, the later one on top; four fill
/// the square.
struct DomainMarks: View {
    let coordinator: AppCoordinator
    let domains: [DomainModel]
    var size = CoveTheme.Size.domainGroup

    /// Where each circle goes, in parts of `unit`: its left and top edge, and how wide it is. The same drawing as the
    /// desktop's `DomainMark.tsx`.
    private struct Place {
        let x, y, size: CGFloat
        var center: CGPoint { CGPoint(x: x + size / 2, y: y + size / 2) }
    }

    private static let unit: CGFloat = 30
    /// What an overlapping circle leaves free around itself.
    private static let gap: CGFloat = 1.5
    private static let places: [Int: [Place]] = [
        2: [Place(x: 0, y: 0, size: 18), Place(x: 12, y: 12, size: 18)],
        3: [Place(x: 7, y: 0, size: 16), Place(x: 0, y: 14, size: 16), Place(x: 14, y: 14, size: 16)],
        4: [
            Place(x: 0, y: 0, size: 15), Place(x: 15, y: 0, size: 15),
            Place(x: 0, y: 15, size: 15), Place(x: 15, y: 15, size: 15),
        ],
    ]

    var body: some View {
        let shown = Array(domains.prefix(4))
        let places = Self.places[shown.count] ?? []
        let scale = size / Self.unit
        ZStack {
            ForEach(Array(zip(shown, places).enumerated()), id: \.element.0.id) { index, item in
                let (domain, place) = item
                let over = shown.count < 4 ? places.dropFirst(index + 1) : []
                DomainMark(coordinator: coordinator, domain: domain, size: place.size * scale)
                    .position(x: place.center.x * scale, y: place.center.y * scale)
                    .overlay {
                        // Cut out rather than painted: the marks lie on glass, over whatever scrolls by.
                        ForEach(Array(over.enumerated()), id: \.offset) { _, other in
                            let hole = (other.size + 2 * Self.gap) * scale
                            Circle()
                                .frame(width: hole, height: hole)
                                .position(x: other.center.x * scale, y: other.center.y * scale)
                                .blendMode(.destinationOut)
                        }
                    }
                    .compositingGroup()
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// What a domain's circle shows, read once so it can also be drawn into a menu's picture.
struct DomainLook {
    let logo: UIImage?
    let label: String
    let tint: CoveTheme.DomainTint

    @MainActor init(coordinator: AppCoordinator, domain: DomainModel) {
        logo = coordinator.domainLogo(domain).flatMap { UIImage(data: $0.data) }
        label = DomainName.label(domain.record.name)
        let joined = coordinator.appStore.domains.map(\.id)
        tint = CoveTheme.DomainTint.all[DomainName.tint(domain.id, joined: joined)]
    }
}

struct DomainFace: View {
    let look: DomainLook
    let size: CGFloat

    var body: some View {
        ZStack {
            if let logo = look.logo {
                Image(uiImage: logo).resizable().scaledToFill()
            } else {
                look.tint.ground
                Text(verbatim: look.label)
                    // design-lint: allow H5 half the circle, drawn as part of the mark
                    .font(.system(size: size / 2, weight: .semibold))
                    .foregroundStyle(look.tint.ink)
            }
        }
        .frame(width: size, height: size)
        .clipShape(.circle)
        .overlay { Circle().strokeBorder(CoveTheme.Colors.lineStrong, lineWidth: CoveTheme.Size.hairline) }
    }

    /// The circle as a picture: a system menu takes nothing else before an item's name.
    @MainActor func picture(dark: Bool, scale: CGFloat) -> UIImage {
        let renderer = ImageRenderer(content: environment(\.colorScheme, dark ? .dark : .light))
        renderer.scale = scale
        return (renderer.uiImage ?? UIImage()).withRenderingMode(.alwaysOriginal)
    }
}
