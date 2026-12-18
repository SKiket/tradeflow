import Link from "next/link";

import { COPALLA_PRIVACY_URL, COPALLA_TERMS_URL } from "@/lib/legal";

export function LegalLinks({
  className,
  linkClassName,
}: {
  className?: string;
  linkClassName?: string;
}) {
  return (
    <p className={className}>
      <Link href={COPALLA_PRIVACY_URL} className={linkClassName}>
        Privacy
      </Link>
      <span aria-hidden> · </span>
      <Link href={COPALLA_TERMS_URL} className={linkClassName}>
        Terms
      </Link>
    </p>
  );
}

/** Understated footer pair, matching Powered by Jelillow. */
export function StorefrontLegalFooter() {
  return (
    <LegalLinks
      className="pb-2 text-center text-[11px] text-[color:var(--tf-text-muted)]"
      linkClassName="underline-offset-2 hover:underline"
    />
  );
}
