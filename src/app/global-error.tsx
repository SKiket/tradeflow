"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

import {
  GLOBAL_ERROR_BG,
  GLOBAL_ERROR_BORDER,
  GLOBAL_ERROR_BUTTON_BG,
  GLOBAL_ERROR_BUTTON_TEXT,
  GLOBAL_ERROR_TEXT,
  GLOBAL_ERROR_TEXT_SECONDARY,
} from "@/lib/brand/constants";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          fontFamily: "DM Sans, Syne, ui-sans-serif",
          margin: 0,
          padding: "2rem",
          background: GLOBAL_ERROR_BG,
          color: GLOBAL_ERROR_TEXT,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/jelillow-logo-horizontal-primary.svg"
          alt="Jelillow"
          width={180}
          height={40}
          style={{ display: "block", marginBottom: "1.5rem" }}
        />
        <h1 style={{ fontSize: "1.25rem", marginBottom: "0.5rem" }}>
          Something went wrong
        </h1>
        <p style={{ color: GLOBAL_ERROR_TEXT_SECONDARY, marginBottom: "1rem" }}>
          Please refresh the page. If the problem continues, try again later.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            border: `1px solid ${GLOBAL_ERROR_BORDER}`,
            borderRadius: 8,
            padding: "0.5rem 0.75rem",
            background: GLOBAL_ERROR_BUTTON_BG,
            color: GLOBAL_ERROR_BUTTON_TEXT,
            cursor: "pointer",
          }}
        >
          Reload
        </button>
      </body>
    </html>
  );
}
