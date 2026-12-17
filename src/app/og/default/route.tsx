import { readFileSync } from "node:fs";
import { join } from "node:path";

export const contentType = "image/png";

export function GET() {
  const filePath = join(
    process.cwd(),
    "public",
    "brand",
    "jelillow-og-default.png",
  );
  const body = readFileSync(filePath);
  return new Response(body, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control":
        "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}
