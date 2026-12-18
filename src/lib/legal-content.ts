import { readFile } from "node:fs/promises";
import path from "node:path";

export async function readLegalMarkdown(
  doc: "privacy" | "terms",
): Promise<string> {
  return readFile(
    path.join(process.cwd(), "content", "legal", `${doc}.md`),
    "utf8",
  );
}
