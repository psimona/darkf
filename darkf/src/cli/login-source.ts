// The login source (docs/specs/_built/daemon-hook/design.md, "Core Logic: Start
// rule" step 1 and "Block rule" step 1). It answers whether a login exists and
// gives the address for the login line. A stored login comes from the
// backplane-connection store at `<stateDir>/login.json`; an environment login
// exists only when the environment holds both an address and a token. The
// token stays in the environment and never enters the returned LoginState.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BACKPLANE_TOKEN_ENV } from "../core/backplane-env.ts";
import { normalizeBackplaneAddress } from "./backplane-address.ts";
import type { LoginState } from "./daemon-types.ts";

/** Environment names supplied by backplane-connection for a login. */
export const LOGIN_ADDRESS_ENV = "DARKF_BACKPLANE_ADDRESS";
export const LOGIN_TOKEN_ENV = BACKPLANE_TOKEN_ENV;

/** The stored login file: `$XDG_STATE_HOME/darkf/login.json`, or
 *  `$HOME/.local/state/darkf/login.json` when XDG_STATE_HOME has no value. */
function loginFile(env: Record<string, string | undefined>): string {
  const base = env.XDG_STATE_HOME || join(env.HOME ?? "", ".local", "state");
  return join(base, "darkf", "login.json");
}

function nonEmpty(value: string | undefined): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The validated address of the stored login, or undefined when the file is
 *  missing, damaged, does not hold a version 1 login, or has an invalid
 *  address. */
function storedLoginAddress(env: Record<string, string | undefined>): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(loginFile(env), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const rec = parsed as Record<string, unknown>;
    if (rec.version !== 1) return undefined;
    return normalizeBackplaneAddress(
      nonEmpty(typeof rec.address === "string" ? rec.address : undefined),
    );
  } catch {
    return undefined;
  }
}

/**
 * Read the login state from the environment and the stored login.
 *
 * An environment login needs both a valid address and a token; a partial or
 * invalid environment login is ignored. An environment login wins over a
 * stored login because it is the address the daemon will use
 * (backplane-connection REQ-4). The result carries no token.
 */
export function readLoginState(env: Record<string, string | undefined> = process.env): LoginState {
  const environmentAddress = normalizeBackplaneAddress(nonEmpty(env[LOGIN_ADDRESS_ENV]));
  const environmentToken = nonEmpty(env[LOGIN_TOKEN_ENV]);
  if (environmentAddress !== undefined && environmentToken !== undefined) {
    return { kind: "active", address: environmentAddress };
  }

  const storedAddress = storedLoginAddress(env);
  if (storedAddress !== undefined) return { kind: "active", address: storedAddress };
  return { kind: "none" };
}
