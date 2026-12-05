import { describe, expect, test } from "bun:test";
import { changelogHead } from "./changelog.ts";

const CHANGELOG = [
  "# Changelog",
  "",
  "## 1.2.0",
  "",
  "### Added",
  "",
  "- the newest feature.",
  "",
  "## 1.1.0",
  "",
  "### Fixed",
  "",
  "- an older fix.",
  "",
].join("\n");

describe("changelogHead", () => {
  test("prints everything before the second ## heading", () => {
    expect(changelogHead(CHANGELOG)).toBe(
      ["# Changelog", "", "## 1.2.0", "", "### Added", "", "- the newest feature."].join("\n"),
    );
  });

  test("a file with one heading prints to the end", () => {
    expect(changelogHead("# Changelog\n\n## 1.0.0\n\n- all of it.")).toBe(
      "# Changelog\n\n## 1.0.0\n\n- all of it.",
    );
  });

  test("a heading-less file prints its head, capped", () => {
    const body = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const head = changelogHead(body);
    expect(head.split("\n")).toHaveLength(80);
    expect(head).toContain("line 0");
  });

  test("trailing blank lines are trimmed", () => {
    expect(changelogHead("## 1.0.0\n\n- x.\n\n\n")).toBe("## 1.0.0\n\n- x.");
  });
});
