import { describe, expect, test } from "bun:test";
import { RunDetail, RunDetailBody, RunsTabContent } from "./run-detail.tsx";

describe("RunDetail / RunsTabContent / RunDetailBody", () => {
  test("the detail view, its extracted body, and the tab's list↔detail switch are defined — the module transforms and loads", () => {
    expect(typeof RunDetail).toBe("function");
    expect(typeof RunDetailBody).toBe("function");
    expect(typeof RunsTabContent).toBe("function");
  });
});
