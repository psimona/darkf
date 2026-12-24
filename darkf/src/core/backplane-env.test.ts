import { afterEach, expect, test } from "bun:test";
import {
  BACKPLANE_TOKEN_ENV,
  withoutBackplaneToken,
  withoutBackplaneTokenInProcess,
} from "./backplane-env.ts";

const saved = process.env[BACKPLANE_TOKEN_ENV];

afterEach(() => {
  if (saved === undefined) delete process.env[BACKPLANE_TOKEN_ENV];
  else process.env[BACKPLANE_TOKEN_ENV] = saved;
});

test("withoutBackplaneToken copies the environment without the token", () => {
  const safe = withoutBackplaneToken({
    PATH: "/bin",
    [BACKPLANE_TOKEN_ENV]: "secret-token",
    EMPTY: undefined,
  });
  expect(safe).toEqual({ PATH: "/bin" });
});

test("withoutBackplaneTokenInProcess hides the token during async work and restores it", async () => {
  process.env[BACKPLANE_TOKEN_ENV] = "secret-token";

  const seen = await withoutBackplaneTokenInProcess(async () => {
    await Promise.resolve();
    return process.env[BACKPLANE_TOKEN_ENV];
  });

  expect(seen).toBeUndefined();
  expect(process.env[BACKPLANE_TOKEN_ENV]).toBe("secret-token");
});

test("withoutBackplaneTokenInProcess restores the token when the callback throws", async () => {
  process.env[BACKPLANE_TOKEN_ENV] = "secret-token";

  await expect(
    withoutBackplaneTokenInProcess(() => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
  expect(process.env[BACKPLANE_TOKEN_ENV]).toBe("secret-token");
});
