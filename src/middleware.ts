import { type NextRequest, NextResponse } from "next/server";

import { getPostAuthPath } from "@/lib/auth/redirect";
import { limitRequest, limitTracking } from "@/lib/rate-limit";
import { createMiddlewareClient } from "@/lib/supabase/middleware";

const TRACKING_PATH = /^\/t\/([^/]+)(?:\/return-slip)?\/?$/;
const PAY_PATH = /^\/pay\/(?:success|cancelled)\/?$/;
const STOREFRONT_PATH = /^\/s\/[^/]+(?:\/p\/[^/]+)?\/?$/;
const BOOKING_PATH = /^\/s\/[^/]+\/book(?:\/confirmed)?\/?$/;

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const tracking = pathname.match(TRACKING_PATH);
  if (tracking) {
    const limited = await limitTracking(request, "tracking", tracking[1], "page");
    return limited ?? NextResponse.next();
  }
  if (PAY_PATH.test(pathname)) {
    return (await limitRequest(request, "pay", "page")) ?? NextResponse.next();
  }
  if (STOREFRONT_PATH.test(pathname)) {
    return (await limitRequest(request, "storefront", "page")) ?? NextResponse.next();
  }
  if (BOOKING_PATH.test(pathname)) {
    return (await limitRequest(request, "bookingPage", "page")) ?? NextResponse.next();
  }

  const { supabase, response } = createMiddlewareClient(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (pathname.startsWith("/dashboard")) {
    if (!user) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/login";
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }
    return response;
  }

  if (pathname === "/onboarding") {
    if (!user) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/login";
      return NextResponse.redirect(loginUrl);
    }

    const destination = await getPostAuthPath(supabase);
    const finishingStep = request.nextUrl.searchParams.get("step");
    const addingAnother = request.nextUrl.searchParams.get("add") === "1";
    if (destination === "/dashboard" && !finishingStep && !addingAnother) {
      const dashboardUrl = request.nextUrl.clone();
      dashboardUrl.pathname = "/dashboard";
      return NextResponse.redirect(dashboardUrl);
    }

    return response;
  }

  if (pathname === "/login" && user) {
    const destination = await getPostAuthPath(supabase);
    if (destination !== "/login") {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = destination;
      redirectUrl.search = "";
      return NextResponse.redirect(redirectUrl);
    }
  }

  return response;
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/login",
    "/onboarding",
    "/t/:orderRef",
    "/t/:orderRef/return-slip",
    "/pay/success",
    "/pay/cancelled",
    "/s/:slug",
    "/s/:slug/p/:productId",
    "/s/:slug/book",
    "/s/:slug/book/confirmed",
  ],
};
