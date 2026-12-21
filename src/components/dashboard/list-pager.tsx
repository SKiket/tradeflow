import Link from "next/link";

export function ListPager({
  page,
  pageCount,
  showing,
  prevHref,
  nextHref,
}: {
  page: number;
  pageCount: number;
  showing: string;
  prevHref: string | null;
  nextHref: string | null;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-muted-foreground">{showing}</p>
      {pageCount > 1 ? (
        <div className="flex gap-2">
          {prevHref ? (
            <Link
              href={prevHref}
              className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium hover:bg-muted"
            >
              Previous
            </Link>
          ) : (
            <span className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium text-muted-foreground opacity-50">
              Previous
            </span>
          )}
          <span className="inline-flex h-9 items-center px-1 text-sm tabular-nums text-muted-foreground">
            {page} / {pageCount}
          </span>
          {nextHref ? (
            <Link
              href={nextHref}
              className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium hover:bg-muted"
            >
              Next
            </Link>
          ) : (
            <span className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium text-muted-foreground opacity-50">
              Next
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
