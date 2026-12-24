import { describe, expect, test } from "bun:test";
import { DAEMON_PACKAGE, registryBaseUrl } from "./daemon-registry.ts";

describe("registryBaseUrl", () => {
  test("appends /npm to the validated and normalized address", () => {
    expect(DAEMON_PACKAGE).toBe("darkf-daemon");
    expect(registryBaseUrl("https://bp.example.test")).toBe("https://bp.example.test/npm");
    expect(registryBaseUrl("  https://bp.example.test///  ")).toBe("https://bp.example.test/npm");
    expect(registryBaseUrl("http://localhost:4280")).toBe("http://localhost:4280/npm");
    expect(registryBaseUrl("https://bp.example.test/base/")).toBe(
      "https://bp.example.test/base/npm",
    );
  });

  test("returns undefined for a missing or invalid address", () => {
    for (const address of [
      undefined,
      "",
      "   ",
      "///",
      "http://bp.example.test",
      "ftp://bp.example.test",
      "bp.example.test",
      "https://user:pass@bp.example.test",
      "https://bp.example.test?x=1",
      "https://bp.example.test#frag",
    ]) {
      expect(registryBaseUrl(address)).toBeUndefined();
    }
  });
});
