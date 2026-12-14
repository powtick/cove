// Only host names and unicast IPs cross this boundary. The hub supplies the port and the pinned key.
import * as z from "zod";

const ipv4 = z.ipv4().refine((ip) => {
  const first = Number(ip.split(".")[0]);
  return first > 0 && first < 224 && first !== 127 && !ip.startsWith("169.254.");
});
const ipv6 = z.ipv6().refine((ip) => /^(?:[23][0-9a-f]{3}|f[cd][0-9a-f]{2}):/i.test(ip) && !ip.includes("%"));
export const InterfaceIpSchema = z.union([ipv4, ipv6]);
export const NetworkNameSchema = z.hostname().refine((name) => /\.[a-z][a-z0-9-]*$/i.test(name));
export const NetworkHostsSchema = z
  .array(z.union([InterfaceIpSchema, NetworkNameSchema]))
  .min(1)
  .max(128);

/** A local endpoint, including the default route before the first external address is known. */
export function isLoopbackEndpoint(addr: string): boolean {
  return /^(?:127(?:\.\d{1,3}){3}|localhost\.?|\[::1\]):\d+$/i.test(addr);
}
