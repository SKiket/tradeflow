import Link from "next/link";

import { ListPager } from "@/components/dashboard/list-pager";
import { listInboxThreadsPage } from "@/lib/inbox/list-threads";

import { requireSeller } from "../require-seller";
import { InboxList } from "./inbox-list";

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;
  const { supabase, businessId } = await requireSeller();

  let list;
  try {
    list = await listInboxThreadsPage(supabase, businessId, pageParam);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Inbox</h1>
        <p className="text-sm text-destructive">
          Couldn&apos;t load conversations. {message}
        </p>
      </div>
    );
  }

  const showing =
    list.total === 0
      ? ""
      : `Showing ${list.from}-${list.to} of ${list.total} conversations`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="tf-page-heading">Inbox</h1>
          <p className="text-sm text-muted-foreground">
            {list.total === 0
              ? "Your WhatsApp conversations will appear here."
              : `${list.total} conversation${list.total === 1 ? "" : "s"}, newest first.`}
          </p>
        </div>
        <Link
          href="/dashboard/inbox/preview"
          className="inline-flex h-8 items-center rounded-lg border px-3 text-sm font-medium hover:bg-muted"
        >
          Preview AI replies
        </Link>
      </div>
      <InboxList threads={list.threads} />
      {list.total > 0 ? (
        <ListPager
          page={list.page}
          pageCount={list.pageCount}
          showing={showing}
          prevHref={
            list.page > 1 ? `/dashboard/inbox?page=${list.page - 1}` : null
          }
          nextHref={
            list.page < list.pageCount
              ? `/dashboard/inbox?page=${list.page + 1}`
              : null
          }
        />
      ) : null}
    </div>
  );
}
