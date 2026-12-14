# @agent-bridge/raw

Export, exchange and fixture formats, without I/O: `raw.jsonl` (one `RawRecord` per line; `recordLine`, `exportRawJsonl`, the incremental `JsonlDecoder` and `AppendCheck` for the strictly increasing `seq`), `term.cast` (asciicast v2 headers and events, read with `parseCast` and written line by line), and `TermEntry`, one entry of a session's terminal log as the bridge asks a product to store it, which `exportCast` turns into a `term.cast`. These are not storage formats: a product stores records however it likes, and any store can export a session to these two files.
