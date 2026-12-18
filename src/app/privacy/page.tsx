import type { Metadata } from "next";

import { LegalDocumentPage } from "@/components/brand/legal-document";
import { readLegalMarkdown } from "@/lib/legal-content";

export const metadata: Metadata = {
  title: "Privacy Policy | Jelillow",
};

export default async function PrivacyPage() {
  const markdown = await readLegalMarkdown("privacy");
  return <LegalDocumentPage markdown={markdown} />;
}
