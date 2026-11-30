"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { clearToken, getToken } from "../lib/api";

export default function AppShell({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const isLoginPage = pathname === "/login";
  const [authorized, setAuthorized] = useState(isLoginPage);

  useEffect(() => {
    if (isLoginPage) {
      setAuthorized(true);
      return;
    }

    const token = getToken();
    if (!token) {
      setAuthorized(false);
      router.replace("/login");
      return;
    }

    setAuthorized(true);
  }, [isLoginPage, pathname, router]);

  function handleLogout() {
    clearToken();
    router.replace("/login");
  }

  if (isLoginPage) {
    return <main className="min-h-screen">{children}</main>;
  }

  if (!authorized) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Checking session...
      </div>
    );
  }

  const isActive = (href) =>
    href === "/"
      ? pathname === "/" || pathname === "/dashboard"
      : pathname.startsWith(href);

  const navLinkClass = (href) =>
    `rounded px-3 py-1.5 text-sm font-medium ${
      isActive(href)
        ? "bg-slate-900 text-white"
        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
    }`;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-6">
            <Link href="/" className="text-base font-semibold text-slate-900">
              Outreach
            </Link>
            <nav className="flex items-center gap-2">
              <Link href="/" className={navLinkClass("/")}>
                Dashboard
              </Link>
              <Link href="/mailboxes" className={navLinkClass("/mailboxes")}>
                Mailboxes
              </Link>
              <Link href="/campaigns" className={navLinkClass("/campaigns")}>
                Campaigns
              </Link>
              <Link href="/inbox" className={navLinkClass("/inbox")}>
                Inbox
              </Link>
            </nav>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            Logout
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
