// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public enum TopicHomeReason: String, Codable, Hashable, Sendable, CaseIterable {
    case alreadyExists = "already_exists"
    case gitInit = "git_init"
    case gitCommit = "git_commit"
    case registerFailed = "register_failed"
    case missingHome = "missing_home"
    case unsafeDirectory = "unsafe_directory"
    case unsupportedEntry = "unsupported_entry"
    case invalidPath = "invalid_path"
    case invalidOffset = "invalid_offset"
    case shortRead = "short_read"
    case shortWrite = "short_write"
    case sourceChanged = "source_changed"
    case verificationFailed = "verification_failed"
    case invalidReply = "invalid_reply"
    case interruptFailed = "interrupt_failed"
    case missingSummary = "missing_summary"
    case stillRunning = "still_running"
    case ioError = "io_error"
    case eACCES = "EACCES"
    case ePERM = "EPERM"
    case eNOSPC = "ENOSPC"
    case eDQUOT = "EDQUOT"
    case eROFS = "EROFS"
    case eNOENT = "ENOENT"
    case eEXIST = "EEXIST"
    case eBUSY = "EBUSY"
    case eNAMETOOLONG = "ENAMETOOLONG"
    case eMFILE = "EMFILE"
    case eIO = "EIO"
    case eLOOP = "ELOOP"
    case eNOTDIR = "ENOTDIR"
    case eNOTEMPTY = "ENOTEMPTY"
    case eXDEV = "EXDEV"
}
