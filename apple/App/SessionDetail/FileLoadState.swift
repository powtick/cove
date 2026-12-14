/// File readers keep a complete payload only after a successful request.
enum FileLoadState<Value> {
    case idle
    case loading
    case loaded(Value)
    case failed
}
