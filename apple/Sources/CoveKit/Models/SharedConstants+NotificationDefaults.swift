extension SharedConstants {
    var resolvingNotificationDefaults: Self {
        var values = self
        values.notifyHeartbeatMs = notifyHeartbeatMs ?? Self.defaults.notifyHeartbeatMs
        values.presenceReportIntervalMs = presenceReportIntervalMs ?? Self.defaults.presenceReportIntervalMs
        values.pushEscalateMs = pushEscalateMs ?? Self.defaults.pushEscalateMs
        return values
    }
}
