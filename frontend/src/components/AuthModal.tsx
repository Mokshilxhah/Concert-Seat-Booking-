"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { useToast } from "./Toaster";
import type { AuthUser } from "./AuthProvider";

interface AuthModalProps {
  open: boolean;
  concertSlug?: string;
  concertTitle?: string;
  onClose: () => void;
  onAuthenticated: (user: AuthUser, token: string) => void;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

const DEMO_USERS = [
  { email: "user.a@ticketpulse.dev", name: "User A" },
  { email: "user.b@ticketpulse.dev", name: "User B" },
];

export function AuthModal({
  open,
  concertSlug,
  concertTitle,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const router = useRouter();
  const { showToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [demoIdx, setDemoIdx] = useState(0);
  const [demoAllowed, setDemoAllowed] = useState(false);

  useEffect(() => {
    if (!open) return;
    fetch(`${API_URL}/api/auth/providers`)
      .then((r) => (r.ok ? (r.json() as Promise<{ demoAllowed?: boolean }>) : {}))
      .then((p: { demoAllowed?: boolean }) => setDemoAllowed(Boolean(p.demoAllowed)))
      .catch(() => setDemoAllowed(false));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleContinueWithGoogle = async () => {
    setLoading(true);
    try {
      const providersRes = await fetch(`${API_URL}/api/auth/providers`);
      const providers = await providersRes.json().catch(() => ({}));

      if (providers.googleConfigured) {
        const qs = concertSlug
          ? `?concert=${encodeURIComponent(concertSlug)}`
          : "";
        window.location.href = `${API_URL}/api/auth/google${qs}`;
        return;
      }

      if (providers.demoAllowed) {
        const picked = DEMO_USERS[demoIdx] || DEMO_USERS[0];
        const demoRes = await fetch(`${API_URL}/api/auth/google/demo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(picked),
        });
        const data = await demoRes.json().catch(() => ({}));
        if (!demoRes.ok || !data.user || !data.token) {
          showToast(data.error || "Sign in failed", "error");
          return;
        }
        showToast(`Signed in as ${picked.name}`, "success");
        onAuthenticated(data.user, data.token);
        if (concertSlug) {
          router.push(`/concerts/${concertSlug}`);
        }
        return;
      }

      showToast("Google sign-in not configured", "error");
    } catch {
      showToast("Backend API is offline", "info");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Continue with Google"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-sm bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-gray-200 overflow-hidden"
      >
        <div className="bg-black text-white px-5 py-4 flex items-center justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold leading-tight">
              Continue to TicketPulse
            </h2>
            {concertTitle && (
              <p className="text-[11px] text-gray-400 truncate mt-0.5">
                {concertTitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-3">
          <button
            type="button"
            disabled={loading}
            onClick={handleContinueWithGoogle}
            className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 active:bg-gray-100 disabled:opacity-60 text-sm font-semibold text-[#111827] shadow-xs transition-colors cursor-pointer"
          >
            <svg
              className="w-5 h-5 shrink-0"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            <span>
              {loading ? "Connecting to Google..." : "Continue with Google"}
            </span>
          </button>

          {demoAllowed && (
            <div className="flex items-center justify-center gap-2 text-[11px] text-gray-500">
              <span>Dev test account:</span>
              {DEMO_USERS.map((u, idx) => (
                <button
                  key={u.email}
                  type="button"
                  onClick={() => setDemoIdx(idx)}
                  className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                    demoIdx === idx
                      ? "bg-[#111827] text-white"
                      : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                  }`}
                >
                  {u.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
