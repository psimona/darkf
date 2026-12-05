// `darkf changelog` (self-update spec, 2026-12-05): print what changed in
// the installed release, so the upgrade notice can point at a real answer
// instead of a version number alone. Pure here: the section extraction is
// testable without the file; `index.ts` owns the path and the print.

const MAX_LINES = 80;

/** The newest changelog section: everything before the second `## ` heading
 *  (the first heading is the newest release or `Unreleased`), capped so a
 *  pathologically long section still prints as a digest. Never returns an
 *  empty string — a heading-less file prints its head lines. */
export function changelogHead(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let headings = 0;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      headings += 1;
      if (headings === 2) break;
    }
    out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}
