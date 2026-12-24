import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOGIN_ADDRESS_ENV, LOGIN_TOKEN_ENV, readLoginState } from "./login-source.ts";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-login-source-"));
  roots.push(dir);
  return dir;
}

function envFor(stateHome: string, extra: Record<string, string | undefined> = {}) {
  return { HOME: stateHome, XDG_STATE_HOME: stateHome, ...extra };
}

function writeLoginFile(stateHome: string, content: unknown, file = "login.json"): void {
  const dir = join(stateHome, "darkf");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), typeof content === "string" ? content : JSON.stringify(content));
}

describe("readLoginState", () => {
  test("no stored login and no environment login reads none (REQ-1, D-5)", () => {
    const stateHome = scratch();

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("a stored login is active with its address (REQ-1, REQ-4)", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, {
      version: 1,
      address: "https://example.test",
      authenticated: false,
    });

    expect(readLoginState(envFor(stateHome))).toEqual({
      kind: "active",
      address: "https://example.test",
    });
  });

  test("the stored login falls back to HOME when XDG_STATE_HOME is unset", () => {
    const home = scratch();
    mkdirSync(join(home, ".local", "state", "darkf"), { recursive: true });
    writeFileSync(
      join(home, ".local", "state", "darkf", "login.json"),
      JSON.stringify({ version: 1, address: "https://home.test", authenticated: true }),
    );

    expect(readLoginState({ HOME: home })).toEqual({
      kind: "active",
      address: "https://home.test",
    });
  });

  test("an empty XDG_STATE_HOME uses the HOME fallback", () => {
    const home = scratch();
    mkdirSync(join(home, ".local", "state", "darkf"), { recursive: true });
    writeFileSync(
      join(home, ".local", "state", "darkf", "login.json"),
      JSON.stringify({ version: 1, address: "https://fallback.test", authenticated: false }),
    );

    expect(readLoginState({ HOME: home, XDG_STATE_HOME: "" })).toEqual({
      kind: "active",
      address: "https://fallback.test",
    });
  });

  test("a missing stored login file reads none", () => {
    const stateHome = scratch();

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("the stored login address is normalized (REQ-3)", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, address: "  https://stored.example.test///  " });

    expect(readLoginState(envFor(stateHome))).toEqual({
      kind: "active",
      address: "https://stored.example.test",
    });
  });

  test("a stored login with an invalid address reads none (REQ-4)", () => {
    for (const address of [
      "http://remote.example.test",
      "https://user:pass@example.test",
      "https://example.test?x=1",
      "https://example.test#frag",
      "not-a-url",
    ]) {
      const stateHome = scratch();
      writeLoginFile(stateHome, { version: 1, address });
      expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
    }
  });

  test("a damaged stored login file reads none", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, "{not json");

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("a stored login with an unknown version reads none", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 2, address: "https://example.test" });

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("a stored login with no address reads none", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, authenticated: true });

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("a stored login with an empty address reads none", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, address: "  " });

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("a stored login with a non-string address reads none", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, address: 42 });

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("a stored login whose JSON is not an object reads none", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, "null");

    expect(readLoginState(envFor(stateHome))).toEqual({ kind: "none" });
  });

  test("an environment address with a token is normalized, and loopback HTTP is allowed (REQ-3)", () => {
    const stateHome = scratch();

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: " http://localhost:4280/ ",
          [LOGIN_TOKEN_ENV]: "secret-token",
        }),
      ),
    ).toEqual({ kind: "active", address: "http://localhost:4280" });
  });

  test("an invalid environment address is ignored and falls back to a stored login (REQ-4)", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, address: "https://stored.test" });

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: "http://remote.example.test",
          [LOGIN_TOKEN_ENV]: "secret-token",
        }),
      ),
    ).toEqual({ kind: "active", address: "https://stored.test" });
  });

  test("an environment address and token read active at the address (D-6)", () => {
    const stateHome = scratch();

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: "https://env.test",
          [LOGIN_TOKEN_ENV]: "secret-token",
        }),
      ),
    ).toEqual({ kind: "active", address: "https://env.test" });
  });

  test("the environment login result carries no token (REQ-4, D-10)", () => {
    const stateHome = scratch();

    const state = readLoginState(
      envFor(stateHome, {
        [LOGIN_ADDRESS_ENV]: "https://env.test",
        [LOGIN_TOKEN_ENV]: "secret-token",
      }),
    );

    expect(state).toEqual({ kind: "active", address: "https://env.test" });
    expect(JSON.stringify(state)).not.toContain("secret-token");
  });

  test("an environment address alone reads none (D-6)", () => {
    const stateHome = scratch();

    expect(readLoginState(envFor(stateHome, { [LOGIN_ADDRESS_ENV]: "https://env.test" }))).toEqual({
      kind: "none",
    });
  });

  test("an environment token alone reads none (D-6)", () => {
    const stateHome = scratch();

    expect(readLoginState(envFor(stateHome, { [LOGIN_TOKEN_ENV]: "secret-token" }))).toEqual({
      kind: "none",
    });
  });

  test("empty environment values read none", () => {
    const stateHome = scratch();

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: " ",
          [LOGIN_TOKEN_ENV]: "",
        }),
      ),
    ).toEqual({ kind: "none" });
  });

  test("a partial environment login leaves a stored login active", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, address: "https://stored.test" });

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: "https://env.test",
        }),
      ),
    ).toEqual({ kind: "active", address: "https://stored.test" });
  });

  test("a complete environment login wins over the stored login address", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, { version: 1, address: "https://stored.test" });

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: "https://env.test",
          [LOGIN_TOKEN_ENV]: "secret-token",
        }),
      ),
    ).toEqual({ kind: "active", address: "https://env.test" });
  });

  test("a damaged stored login does not block a complete environment login", () => {
    const stateHome = scratch();
    writeLoginFile(stateHome, "{broken");

    expect(
      readLoginState(
        envFor(stateHome, {
          [LOGIN_ADDRESS_ENV]: "https://env.test",
          [LOGIN_TOKEN_ENV]: "secret-token",
        }),
      ),
    ).toEqual({ kind: "active", address: "https://env.test" });
  });
});
