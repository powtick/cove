import Foundation

/// Value stored for one field in a form interaction card (`design/fixtures/form.js`).
public enum FormFieldValue: Hashable, Sendable {
    case text(String)
    case bool(Bool)
    case multiChoice([String])
}

/// Validation failure for a form field, matching `design/fixtures/form.js`.
public enum FormFieldError: Hashable, Sendable {
    case number
    case integer
    case range(min: Double, max: Double)
    case atLeast(min: Double)
    case atMost(max: Double)
    case length(min: Int, max: Int)
    case lengthAtLeast(min: Int)
    case lengthAtMost(max: Int)
    case pick(min: Int, max: Int)
    case pickAtLeast(min: Int)
    case pickAtMost(max: Int)
}

/// Covalent field descriptor decoupled from `AgentBridgeKit` for SwiftUI form cards (`C11`).
public struct FormFieldDescriptor: Identifiable, Hashable, Sendable {
    public enum Kind: Hashable, Sendable {
        case string
        case number
        case integer
        case boolean
        case choice
        case multiChoice
    }

    public struct Choice: Identifiable, Hashable, Sendable {
        public var id: String { value }
        public let value: String
        public let label: String

        public init(value: String, label: String) {
            self.value = value
            self.label = label
        }
    }

    public let id: String
    public let label: String
    public let description: String?
    public let kind: Kind
    public let required: Bool
    public let choices: [Choice]
    public let defaultValue: FormFieldValue
    public let min: Double?
    public let max: Double?
    public let secret: Bool

    public init(
        id: String,
        label: String,
        description: String? = nil,
        kind: Kind,
        required: Bool = false,
        choices: [Choice] = [],
        defaultValue: FormFieldValue? = nil,
        min: Double? = nil,
        max: Double? = nil,
        secret: Bool = false
    ) {
        self.id = id
        self.label = label
        self.description = description
        self.kind = kind
        self.required = required
        self.choices = choices
        if let defaultValue {
            self.defaultValue = defaultValue
        } else {
            switch kind {
            case .boolean: self.defaultValue = .bool(false)
            case .multiChoice: self.defaultValue = .multiChoice([])
            case .string, .number, .integer, .choice: self.defaultValue = .text("")
            }
        }
        self.min = min
        self.max = max
        self.secret = secret
    }
}

/// Pure form initialization, live bounds checking, and submit-readiness (`design/fixtures/form.js`).
public enum FormValidation {
    public static func initialValues(for fields: [FormFieldDescriptor]) -> [String: FormFieldValue] {
        var result: [String: FormFieldValue] = [:]
        result.reserveCapacity(fields.count)
        for field in fields {
            result[field.id] = field.defaultValue
        }
        return result
    }

    /// Checks a field's current value against type and min/max bounds.
    /// Empty required fields return `nil` here and instead disable the Submit button.
    public static func error(for field: FormFieldDescriptor, value: FormFieldValue?) -> FormFieldError? {
        switch field.kind {
        case .number, .integer:
            guard case .text(let raw) = value else { return nil }
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            guard let parsed = Double(trimmed), parsed.isFinite else {
                return .number
            }
            if field.kind == .integer, parsed.rounded(.towardZero) != parsed {
                return .integer
            }
            if let low = field.min, let high = field.max, parsed < low || parsed > high {
                return .range(min: low, max: high)
            }
            if let low = field.min, parsed < low {
                return .atLeast(min: low)
            }
            if let high = field.max, parsed > high {
                return .atMost(max: high)
            }
            return nil

        case .multiChoice:
            guard case .multiChoice(let picked) = value, !picked.isEmpty else { return nil }
            let count = picked.count
            let low = field.min.map { Int($0) }
            let high = field.max.map { Int($0) }
            if let low, let high, count < low || count > high {
                return .pick(min: low, max: high)
            }
            if let low, count < low {
                return .pickAtLeast(min: low)
            }
            if let high, count > high {
                return .pickAtMost(max: high)
            }
            return nil

        case .boolean, .choice:
            return nil

        case .string:
            guard case .text(let text) = value, !text.isEmpty else { return nil }
            let count = text.count
            let low = field.min.map { Int($0) }
            let high = field.max.map { Int($0) }
            if let low, let high, count < low || count > high {
                return .length(min: low, max: high)
            }
            if let low, count < low {
                return .lengthAtLeast(min: low)
            }
            if let high, count > high {
                return .lengthAtMost(max: high)
            }
            return nil
        }
    }

    public static func isFilled(_ field: FormFieldDescriptor, value: FormFieldValue?) -> Bool {
        switch field.kind {
        case .boolean:
            return true
        case .multiChoice:
            guard case .multiChoice(let list) = value else { return false }
            return !list.isEmpty
        case .string, .number, .integer, .choice:
            guard case .text(let text) = value else { return false }
            return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    public static func canSubmit(fields: [FormFieldDescriptor], values: [String: FormFieldValue]) -> Bool {
        fields.allSatisfy { field in
            let value = values[field.id]
            return (!field.required || isFilled(field, value: value)) && error(for: field, value: value) == nil
        }
    }
}
