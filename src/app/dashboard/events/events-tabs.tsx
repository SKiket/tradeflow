"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { eventsCopy } from "@/lib/events/copy";
import { cn } from "@/lib/utils";

export function EventsTabs({ lang }: { lang: "en" | "fr" }) {
  const copy = eventsCopy(lang);
  const pathname = usePathname();
  const tabs = [
    { href: "/dashboard/events", label: copy.list, exact: true },
    { href: "/dashboard/events/new", label: copy.newEvent },
    { href: "/dashboard/events/settings", label: copy.settings },
  ];

  return (
    <nav className="flex gap-1 overflow-x-auto" aria-label={copy.title}>
      {tabs.map((tab) => {
        const active = tab.exact
          ? pathname === tab.href
          : pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={cn(
              "inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium",
              active
                ? "bg-[var(--copalla-navy)] text-[var(--copalla-white)]"
                : "border border-[var(--copalla-navy)] text-[var(--copalla-navy)]",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
