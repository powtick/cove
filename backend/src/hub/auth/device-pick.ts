// Which device row a pairing or a node join lands on (docs/architecture/tables.md `devices`). Pure: the caller loads
// the rows and applies the pick. One physical device is one row: rows are merged by hardware id. Removed rows come
// back.

/** What the decisions need of a `devices` row. */
export interface DeviceRow {
  readonly id: string;
  readonly name: string;
  readonly hardware_id: string | null;
  readonly removed_at: string | null;
}

export type DevicePick =
  | { readonly kind: "use"; readonly id: string }
  | { readonly kind: "revive"; readonly id: string; readonly name: string }
  | { readonly kind: "create"; readonly name: string; readonly hardware_id: string | null };

const FALLBACK_NAME = "Device";

/** `wanted`, or `wanted (2)`, `(3)`, … when the name is taken. `taken` holds lower-cased names of devices in use. */
export function uniqueDeviceName(wanted: string, taken: ReadonlySet<string>): string {
  const base = wanted.trim() === "" ? FALLBACK_NAME : wanted.trim();
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export interface HardwareFacts {
  readonly hardware_id?: string | undefined;
  /** The name the device reports. */
  readonly wanted_name: string;
  /** The device in use with this hardware id, if any. */
  readonly active?: DeviceRow | undefined;
  /** Otherwise the latest removed device with this hardware id, if any. */
  readonly removed?: DeviceRow | undefined;
  /** Lower-cased names of devices in use. */
  readonly taken_names: ReadonlySet<string>;
}

/** The device a role with this hardware id lands on. */
export function pickByHardware(facts: HardwareFacts): DevicePick {
  const fresh = (hardwareId: string | null): DevicePick => ({ kind: "create", name: uniqueDeviceName(facts.wanted_name, facts.taken_names), hardware_id: hardwareId });
  if (facts.hardware_id === undefined) return fresh(null);
  if (facts.active !== undefined) return { kind: "use", id: facts.active.id };
  if (facts.removed !== undefined) {
    return { kind: "revive", id: facts.removed.id, name: uniqueDeviceName(facts.removed.name, facts.taken_names) };
  }
  return fresh(facts.hardware_id);
}

/**
 * Whether a removed device can come back as it was: its name is free and no device in use took its hardware id.
 * Otherwise the role goes to another row.
 */
export function canRevive(device: DeviceRow, takenNames: ReadonlySet<string>, activeWithHardware: DeviceRow | undefined): boolean {
  if (takenNames.has(device.name.toLowerCase())) return false;
  return device.hardware_id === null || activeWithHardware === undefined || activeWithHardware.id === device.id;
}
