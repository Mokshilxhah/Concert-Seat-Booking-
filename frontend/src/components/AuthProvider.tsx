"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { AuthModal } from "./AuthModal";
import { useToast } from "./Toaster";

export interface AuthUser {
  id?: string;
  name?: string;
  email: string;
  avatarUrl?: string | null;
}

interface OpenModalOptions {
  concertSlug?: string;
  concertTitle?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  openAuthModal: (opts?: OpenModalOptions) => void;
  closeAuthModal: () => void;
  setSession: (user: AuthUser, token: string) => void;
  logout: () => void;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { showToast } = useToast();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingConcert, setPendingConcert] = useState<{
    slug?: string;
    title?: string;
  }>({});

  const setSession = useCallback((nextUser: AuthUser, nextToken: string) => {
    setUser(nextUser);
    setToken(nextToken);
    window.localStorage.setItem("ticketpulse_user", JSON.stringify(nextUser));
    window.localStorage.setItem("ticketpulse_token", nextToken);
  }, []);

  useEffect(() => {
    try {
      const savedUser = window.localStorage.getItem("ticketpulse_user");
      const savedToken = window.localStorage.getItem("ticketpulse_token");
      if (savedUser && savedToken) {
        setUser(JSON.parse(savedUser) as AuthUser);
        setToken(savedToken);
      }
    } catch {
      // Ignore corrupt local storage
    }

    // Handle Google OAuth redirect callback (?auth_token=...&concert=...)
    const params = new URLSearchParams(window.location.search);
    const oauthToken = params.get("auth_token");
    const oauthError = params.get("auth_error");
    const concertSlug = params.get("concert");

    if (oauthError) {
      window.history.replaceState({}, "", window.location.pathname);
      showToast("Google sign-in failed", "error");
      return;
    }

    if (oauthToken) {
      window.history.replaceState({}, "", window.location.pathname);
      fetch(`${API_URL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${oauthToken}` },
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.user) {
            setSession(data.user as AuthUser, oauthToken);
            showToast("Signed in with Google", "success");
            if (concertSlug) {
              router.push(`/concerts/${concertSlug}`);
            }
          } else {
            showToast("Google session invalid", "error");
          }
        })
        .catch(() => {
          showToast("Failed to verify Google session", "error");
        });
    }
  }, [router, setSession, showToast]);

  const openAuthModal = useCallback((opts?: OpenModalOptions) => {
    setPendingConcert({
      slug: opts?.concertSlug,
      title: opts?.concertTitle,
    });
    setModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const logout = useCallback(() => {
    setUser(null);
    setToken(null);
    window.localStorage.removeItem("ticketpulse_user");
    window.localStorage.removeItem("ticketpulse_token");
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        openAuthModal,
        closeAuthModal,
        setSession,
        logout,
      }}
    >
      {children}
      <AuthModal
        open={modalOpen}
        concertTitle={pendingConcert.title}
        concertSlug={pendingConcert.slug}
        onClose={closeAuthModal}
        onAuthenticated={(u, t) => {
          setSession(u, t);
          setModalOpen(false);
        }}
      />
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
