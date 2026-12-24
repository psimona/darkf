// The daemon package and its registry address. The CLI always runs the latest
// daemon from the login address's `/npm` registry and lets the daemon own
// compatibility checks and error reports.
import { normalizeBackplaneAddress } from "./backplane-address.ts";

export const DAEMON_PACKAGE = "darkf-daemon";

/** Derive the registry base URL from the backplane address: validate and
 *  normalize the address, then append `/npm`. A blank or invalid address
 *  returns undefined (REQ-2). */
export function registryBaseUrl(address: string | undefined): string | undefined {
  const normalized = normalizeBackplaneAddress(address);
  if (normalized === undefined) return undefined;
  return `${normalized}/npm`;
}
