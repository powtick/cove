/// Applies an `ext` patch: a value replaces the namespace, `null` removes it, namespaces not named
/// are kept. Returns `nil` when nothing is left.
public func mergeExt(_ ext: Ext?, _ patch: ExtPatch) -> Ext? {
    var out = ext ?? [:]
    for (key, value) in patch {
        if value == .null { out[key] = nil } else { out[key] = value }
    }
    return out.isEmpty ? nil : out
}
