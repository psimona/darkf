import { describe, expect, test } from "bun:test";
import { normalizeBackplaneAddress } from "./backplane-address.ts";

describe("normalizeBackplaneAddress", () => {
  test("accepts HTTPS addresses and trims whitespace and trailing slashes", () => {
    expect(normalizeBackplaneAddress("https://bp.example.test")).toBe("https://bp.example.test");
    expect(normalizeBackplaneAddress("  https://bp.example.test///  ")).toBe(
      "https://bp.example.test",
    );
    expect(normalizeBackplaneAddress("https://bp.example.test/base/")).toBe(
      "https://bp.example.test/base",
    );
  });

  test("allows HTTP only for loopback hosts", () => {
    expect(normalizeBackplaneAddress("http://localhost:4280")).toBe("http://localhost:4280");
    expect(normalizeBackplaneAddress("http://127.0.0.1:4280")).toBe("http://127.0.0.1:4280");
    expect(normalizeBackplaneAddress("http://[::1]:4280")).toBe("http://[::1]:4280");
    expect(normalizeBackplaneAddress("http://bp.example.test")).toBeUndefined();
  });

  test("rejects blank, malformed, non-HTTP schemes, credentials, query, and fragment", () => {
    const invalid = [
      undefined,
      "",
      "   ",
      "///",
      "bp.example.test",
      "ftp://bp.example.test",
      "file:///tmp/bp",
      "javascript:alert(1)",
      "https://",
      "https://user:pass@bp.example.test",
      "https://user@bp.example.test",
      "https://bp.example.test?x=1",
      "https://bp.example.test#frag",
      "https://bp.example.test/?",
      "https://bp.example.test/#",
    ];
    for (const address of invalid) {
      expect(normalizeBackplaneAddress(address)).toBeUndefined();
    }
  });
});
