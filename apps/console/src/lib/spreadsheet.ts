import { namesOf } from "@olanva/files/table";
import type { ChangeEvent } from "react";

export type Sheet = { name: string; text: string; columns: string[] };

// The file someone chose. The same one can be chosen again once it is put right, which a browser takes for no change
// while it still holds it.
export function chosen(e: ChangeEvent<HTMLInputElement>): File | undefined {
  const f = e.currentTarget.files?.[0];
  e.currentTarget.value = "";
  return f;
}

// A spreadsheet's text and the names of its columns. Fails in words when it isn't one.
export async function sheetOf(f: File): Promise<Sheet> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  // How Excel's and Numbers' own files start, whatever they are called. All four, as a column can be named PK.
  if (["80,75,3,4", "208,207,17,224"].includes(bytes.subarray(0, 4).join()))
    throw new Error("That's not a CSV file yet. Open it in Excel, Numbers or Google Sheets and save it as CSV first.");
  const text = textOf(bytes);
  return { name: f.name, text, columns: namesOf(text).filter(Boolean) };
}

// Some ad tools and Excel write it as UTF-16, and Excel's plain CSV is in Windows' own letters.
function textOf(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
