/// A field of a patch or an update, which has three states: absent (unchanged), `null` (cleared) or
/// a value (replaced).
///
/// `Optional` has only two, so a patch field whose absence and `null` mean different things is a
/// `Patch`. Encoding writes nothing for `.absent`, `null` for `.null` and the value otherwise.
public enum Patch<Value> {
    /// The field is absent: nothing changes.
    case absent
    /// The field is `null`: it is cleared.
    case null
    /// The field holds a value: it replaces the old one.
    case value(Value)

    /// A patch that sets `value`, or clears the field when it is `nil`.
    public init(_ value: Value?) {
        self = value.map { .value($0) } ?? .null
    }

    /// The value, when the patch holds one.
    public var value: Value? {
        if case .value(let value) = self { return value }
        return nil
    }

    /// Whether the field is present (`null` or a value).
    public var isPresent: Bool {
        if case .absent = self { return false }
        return true
    }
}

extension Patch: Equatable where Value: Equatable {}
extension Patch: Hashable where Value: Hashable {}
extension Patch: Sendable where Value: Sendable {}
