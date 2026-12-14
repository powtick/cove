// @ts-check
/**
 * The form card (design/components.md §8 “Form”, ABP `FormField`): starting values, checking a value
 * against its field's bounds, whether the form can be sent, and the answer to send. Shared by the
 * desktop renderer and tests. No I/O.
 */

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   description?: string,
 *   type: string,
 *   required?: boolean,
 *   choices?: { value: string, label?: string }[],
 *   default?: unknown,
 *   min?: number,
 *   max?: number,
 *   secret?: boolean,
 * }} FormField
 * @typedef {string | boolean | string[]} FormValue Numbers stay the text that was typed until sent.
 * @typedef {Record<string, FormValue>} FormValues
 * @typedef {{ key: string, vars?: Record<string, number> }} FormError A string key under `form.`.
 */

const NUMBER = new Set(["number", "integer"]);

/** @param {FormField} field @returns {FormValue} */
function initial(field) {
  if (field.type === "boolean") return field.default === true;
  if (field.type === "multi_choice") return Array.isArray(field.default) ? field.default.map(String) : [];
  if (field.default === undefined || field.default === null) return "";
  return String(field.default);
}

/** @param {FormField[]} fields @returns {FormValues} */
export function initialValues(fields) {
  return Object.fromEntries(fields.map((f) => [f.id, initial(f)]));
}

/**
 * Out of bounds or not a number: shown under the field as soon as it is typed. An empty required
 * field is not an error here; it only keeps the form from being sent.
 * @param {FormField} field
 * @param {FormValue | undefined} value
 * @returns {FormError | null}
 */
export function fieldError(field, value) {
  const { min, max } = field;
  /** @param {string} both @param {string} low @param {string} high */
  const bounds = (both, low, high) =>
    min !== undefined && max !== undefined ? { key: both, vars: { min, max } } : min !== undefined ? { key: low, vars: { min } } : { key: high, vars: { max: /** @type {number} */ (max) } };
  if (NUMBER.has(field.type)) {
    const text = typeof value === "string" ? value.trim() : "";
    if (text === "") return null;
    const n = Number(text);
    if (!Number.isFinite(n)) return { key: "number" };
    if (field.type === "integer" && !Number.isInteger(n)) return { key: "integer" };
    if ((min !== undefined && n < min) || (max !== undefined && n > max)) return bounds("range", "atLeast", "atMost");
    return null;
  }
  if (field.type === "multi_choice") {
    const n = Array.isArray(value) ? value.length : 0;
    if (n === 0) return null;
    if ((min !== undefined && n < min) || (max !== undefined && n > max)) return bounds("pick", "pickAtLeast", "pickAtMost");
    return null;
  }
  if (field.type === "boolean" || field.type === "choice") return null;
  const n = typeof value === "string" ? [...value].length : 0;
  if (n === 0) return null;
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) return bounds("length", "lengthAtLeast", "lengthAtMost");
  return null;
}

/** @param {FormField} field @param {FormValue | undefined} value */
function filled(field, value) {
  if (field.type === "boolean") return true;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "string" && value.trim() !== "";
}

/** Every required field filled and nothing out of bounds. @param {FormField[]} fields @param {FormValues} values */
export function canSubmit(fields, values) {
  return fields.every((f) => (!f.required || filled(f, values[f.id])) && fieldError(f, values[f.id]) === null);
}

/**
 * The values to send: numbers as numbers, empty optional fields left out.
 * @param {FormField[]} fields
 * @param {FormValues} values
 * @returns {Record<string, unknown>}
 */
export function answerOf(fields, values) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const f of fields) {
    const v = values[f.id];
    if (!filled(f, v)) continue;
    out[f.id] = NUMBER.has(f.type) ? Number(String(v).trim()) : v;
  }
  return out;
}

/** The answer as the action log keeps it: secrets masked. @param {FormField[]} fields @param {Record<string, unknown>} answer */
export function maskSecrets(fields, answer) {
  return Object.fromEntries(Object.entries(answer).map(([k, v]) => [k, fields.find((f) => f.id === k)?.secret ? "••••" : v]));
}
