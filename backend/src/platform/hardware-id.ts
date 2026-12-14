// Used by the node and Electron's main process. Only a stable platform identifier may merge two roles.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function readHardwareId(platform = process.platform): Promise<string | undefined> {
  if (platform === "darwin") {
    const result = await exec("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { timeout: 3000 }).catch(() => undefined);
    const uuid = /"IOPlatformUUID"\s*=\s*"([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})"/i.exec(result?.stdout ?? "")?.[1];
    if (uuid && !/^0+$/.test(uuid.replaceAll("-", ""))) return uuid.toUpperCase();
  }
  if (platform === "linux") {
    for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      const id = (await readFile(file, "utf8").catch(() => "")).trim();
      if (/^[\da-f]{32}$/i.test(id) && !/^0+$/.test(id)) return id.toLowerCase();
    }
  }
  return undefined;
}
