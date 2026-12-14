/// Shared keys for the in-app vector marks and notification assets.
public enum AgentMark {
    private static let keys = [
        "claude-code": "claude",
        "codex": "codex",
        "agy": "agy",
        "shell": "shell",
        "claude": "claude",
        "antigravity": "agy",
    ]

    /// Unknown agents have no attachment. The session UI supplies its own fallback.
    public static func key(for agentID: String) -> String? {
        keys[agentID.lowercased()]
    }
}
