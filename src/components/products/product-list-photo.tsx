"use client";

import { useEffect, useRef, useState } from "react";

import { NodesRingMotif } from "@/app/s/[slug]/nodes-ring";

/** 40px rounded thumbnail with the same load/failed handling as storefront ProductPhoto. */
export function ProductListPhoto({ src }: { src: string | null }) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(!src);

  useEffect(() => {
    if (!src) {
      setFailed(true);
      setLoaded(false);
      return;
    }
    setFailed(false);
    setLoaded(false);
    let cancelled = false;
    const check = () => {
      if (cancelled) return;
      const img = imgRef.current;
      if (!img || !img.complete) return;
      if (img.naturalWidth > 0) setLoaded(true);
      else setFailed(true);
    };
    check();
    const t = window.setTimeout(check, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [src]);

  return (
    <div className="relative size-10 shrink-0 overflow-hidden rounded-lg border border-[var(--tf-border)] bg-[var(--tf-bg-page)]">
      <div
        className="absolute inset-0 flex items-center justify-center"
        aria-hidden
      >
        <NodesRingMotif className="h-3/5 w-3/5" />
      </div>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={src}
          alt=""
          className={`relative z-[1] h-full w-full object-cover transition-opacity ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setFailed(true);
            setLoaded(false);
          }}
        />
      ) : null}
    </div>
  );
}
