import type { Metadata } from "next";

import { LegalDocumentPage } from "@/components/brand/legal-document";
import { readLegalMarkdown } from "@/lib/legal-content";

export const metadata: Metadata = {
  title: "Terms of Service | Jelillow",
};

export default async function TermsPage() {
  const markdown = await readLegalMarkdown("terms");
  return <LegalDocumentPage markdown={markdown} />;
}
