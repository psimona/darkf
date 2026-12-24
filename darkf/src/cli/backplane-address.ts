// Backplane address validation shared by the login source, the daemon version
// step, and the `darkf login` command.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Validate and normalize a backplane address: trim whitespace and trailing
 *  slashes. Accept HTTPS, or HTTP on a loopback host only. Reject credentials,
 *  query strings, fragments, and malformed URLs. */
export function normalizeBackplaneAddress(address: string | undefined): string | undefined {
  const trimmed = (address ?? "").trim().replace(/\/+$/, "");
  if (trimmed === "") return undefined;
  if (trimmed.includes("?") || trimmed.includes("#")) return undefined;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  const secure = url.protocol === "https:";
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (!secure && !loopbackHttp) return undefined;
  if (url.hostname === "") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.search !== "" || url.hash !== "") return undefined;

  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname === "/" ? "" : pathname}`;
}
