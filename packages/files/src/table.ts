// A spreadsheet's text as rows. The console reads the names of the columns with this too, so nothing here is Node's.

// What stands between the columns. Excel writes a semicolon where a comma is the decimal mark (B188).
export function commaOf(text: string): string {
  const names =
    text
      .slice(0, LINE)
      .split(/\r?\n/)
      .find((l) => l.trim()) ?? "";
  const plain = names.replace(/"[^"]*"/g, "");
  return [",", ";", "\t"].reduce((most, c) => (plain.split(c).length > plain.split(most).length ? c : most));
}
// Longer than any line of names.
const LINE = 100_000;

export const namesOf = (text: string): string[] =>
  (parseCsv(text.slice(0, LINE), commaOf(text))[0] ?? []).map((c) => c.trim());

// RFC 4180: commas, quoted fields with doubled quotes, CRLF or LF. A BOM is dropped.
export function parseCsv(text: string, comma = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') ((field += '"'), i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === comma) (row.push(field), (field = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      (row.push(field), rows.push(row), (row = []), (field = ""));
    } else field += c;
  }
  if (field !== "" || row.length) (row.push(field), rows.push(row));
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}
