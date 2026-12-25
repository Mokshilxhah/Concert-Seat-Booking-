"use client";

import { useState } from "react";
import Link from "next/link";
import { LogOut, Ticket } from "lucide-react";
import { useAuth } from "./AuthProvider";
import { useToast } from "./Toaster";
import { MyTicketsModal } from "./MyTicketsModal";

export function StaticHeader() {
  const { user, token, openAuthModal, logout } = useAuth();
  const { showToast } = useToast();
  const [ticketsOpen, setTicketsOpen] = useState(false);

  const initial = user
    ? (user.name?.trim()?.[0] || user.email[0] || "U").toUpperCase()
    : null;

  return (
    <>
      <header className="w-full bg-black text-white border-b border-white/10">
        <div className="relative max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between sm:justify-end">
          {/* Centered Name (Simple, No Logo) */}
          <Link
            href="/"
            className="sm:absolute sm:left-1/2 sm:-translate-x-1/2 text-lg sm:text-xl font-bold tracking-tight text-white hover:opacity-90 transition-opacity whitespace-nowrap"
          >
            TicketPulse
          </Link>

          {/* Top Right: Sign In Button OR User Icon + Tickets */}
          <div className="flex items-center gap-2 shrink-0">
            {user && token ? (
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setTicketsOpen(true)}
                  title="My Tickets"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-medium text-white transition-colors cursor-pointer"
                >
                  <Ticket className="w-3.5 h-3.5 text-[#f84464]" />
                  <span className="hidden sm:inline">Tickets</span>
                </button>
                <div
                  className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/10 border border-white/15"
                  title={user.email}
                >
                  {user.avatarUrl ? (
                    <img
                      src={user.avatarUrl}
                      alt={user.name || user.email}
                      className="w-7 h-7 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <span className="w-7 h-7 rounded-full bg-[#f84464] text-white text-xs font-bold flex items-center justify-center shrink-0">
                      {initial}
                    </span>
                  )}
                  <span className="text-xs font-medium text-white max-w-[90px] truncate hidden md:inline">
                    {user.name || user.email.split("@")[0]}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    logout();
                    showToast("Signed out", "info");
                  }}
                  aria-label="Sign out"
                  title="Sign out"
                  className="p-2 rounded-full text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal()}
                className="px-3.5 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold bg-[#f84464] hover:bg-[#e03353] text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {token && (
        <MyTicketsModal
          open={ticketsOpen}
          token={token}
          onClose={() => setTicketsOpen(false)}
        />
      )}
    </>
  );
}
