"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  CalendarDays,
  ClipboardList,
  Ticket,
  Inbox,
  Package,
  Boxes,
  RotateCcw,
  Scale,
  Settings,
  Share2,
  Users,
} from "lucide-react";

import { cn } from "@/lib/utils";

type NavItem = {
  href: string;
  label: string;
  icon: typeof Inbox;
  live: boolean;
};

const NAV: NavItem[] = [
  { href: "/dashboard/inbox", label: "Inbox", icon: Inbox, live: true },
  { href: "/dashboard/orders", label: "Orders", icon: ClipboardList, live: true },
  { href: "/dashboard/bookings", label: "Bookings", icon: CalendarDays, live: true },
  { href: "/dashboard/quotes", label: "Quotes", icon: ClipboardList, live: true },
  { href: "/dashboard/events", label: "Events", icon: Ticket, live: true },
  { href: "/dashboard/returns", label: "Returns", icon: RotateCcw, live: true },
  { href: "/dashboard/disputes", label: "Disputes", icon: Scale, live: true },
  { href: "/dashboard/customers", label: "Customers", icon: Users, live: true },
  { href: "/dashboard/products", label: "Products", icon: Package, live: true },
  { href: "/dashboard/stock", label: "Stock", icon: Boxes, live: true },
  { href: "/dashboard/share", label: "Share", icon: Share2, live: true },
  {
    href: "/dashboard/performance",
    label: "Performance",
    icon: BarChart3,
    live: true,
  },
  { href: "/dashboard/settings", label: "Settings", icon: Settings, live: true },
];

export function DashboardNav({
  orientation,
  shareLabel,
  stockLabel,
  bookingsLabel,
  quotesLabel,
  eventsLabel,
  showBookings,
  showEvents,
}: {
  orientation: "side" | "top";
  /** Optional seller-language override for Share / Partager. */
  shareLabel?: string;
  /** Optional seller-language override for Stock. */
  stockLabel?: string;
  bookingsLabel?: string;
  quotesLabel?: string;
  eventsLabel?: string;
  showBookings?: boolean;
  showEvents?: boolean;
}) {
  const pathname = usePathname();
  const side = orientation === "side";

  return (
    <nav
      className={cn(
        side ? "flex flex-col gap-1" : "flex items-center gap-1 overflow-x-auto",
      )}
      aria-label="Dashboard"
    >
      {NAV.filter((item) => {
        if (
          (item.href === "/dashboard/bookings" || item.href === "/dashboard/quotes") &&
          !showBookings
        ) {
          return false;
        }
        if (item.href === "/dashboard/events" && !showEvents) return false;
        return true;
      }).map((item) => {
        const Icon = item.icon;
        const active = item.live && pathname.startsWith(item.href);

        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "flex items-center gap-2 rounded-lg text-sm font-medium transition-colors",
              side ? "px-3 py-2" : "px-3 py-1.5",
              active
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-sidebar-foreground hover:bg-sidebar-accent/20",
              !item.live && "text-muted-foreground",
            )}
            aria-current={active ? "page" : undefined}
          >
            <Icon className="size-4 shrink-0" />
            {item.href === "/dashboard/share" && shareLabel
              ? shareLabel
              : item.href === "/dashboard/stock" && stockLabel
                ? stockLabel
                : item.href === "/dashboard/bookings" && bookingsLabel
                  ? bookingsLabel
                  : item.href === "/dashboard/quotes" && quotesLabel
                    ? quotesLabel
                    : item.href === "/dashboard/events" && eventsLabel
                      ? eventsLabel
                      : item.label}
            {!item.live && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Soon
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
