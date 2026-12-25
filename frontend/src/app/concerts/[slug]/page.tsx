"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Clock,
  Lock,
  Ticket,
  Users,
} from "lucide-react";
import { StaticHeader } from "@/components/StaticHeader";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/Toaster";
import {
  RazorpayDummyModal,
  type BookingReceipt,
  type RazorpayOrderInfo,
} from "@/components/RazorpayDummyModal";

interface ShowInfo {
  id: string;
  slug: string;
  title: string;
  artist: string;
  venue: string;
  city: string;
  eventDate: string;
  totalSeats: number;
}

interface SectionSummary {
  sectionCode: string;
  sectionName: string;
  tier: string;
  priceInr: number;
  totalSeats: number;
  availableCount: number;
  heldCount: number;
  soldCount: number;
}

interface SeatItem {
  id: number;
  sectionCode: string;
  rowLabel: string;
  seatNumber: number;
  priceInr: number;
  status: "AVAILABLE" | "HELD" | "CONFIRMING" | "SOLD";
}

interface ActiveHold {
  holdId: string;
  expiresAt: string;
  totalAmountInr: number;
  seats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
    priceInr: number;
  }>;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export default function ConcertBookingPage() {
  const params = useParams<{ slug: string }>();
  const slug = String(params?.slug || "");
  const { user, token, openAuthModal, logout } = useAuth();
  const { showToast } = useToast();

  const [show, setShow] = useState<ShowInfo | null>(null);
  const [sections, setSections] = useState<SectionSummary[]>([]);
  const [selectedSection, setSelectedSection] = useState<string>("");
  const [seats, setSeats] = useState<SeatItem[]>([]);
  const [loadingShow, setLoadingShow] = useState(true);
  const [loadingSeats, setLoadingSeats] = useState(false);

  // Virtual waiting room state
  const [queueStatus, setQueueStatus] = useState<{
    admitted: boolean;
    position: number;
    totalInQueue: number;
    estimatedWaitSec: number;
    admissionToken?: string;
  } | null>(null);

  // Selection & Hold state
  const [selectedSeatIds, setSelectedSeatIds] = useState<number[]>([]);
  const [fastExpiryDemo, setFastExpiryDemo] = useState(false);
  const [activeHold, setActiveHold] = useState<ActiveHold | null>(null);
  const [remainingSec, setRemainingSec] = useState(0);
  const [locking, setLocking] = useState(false);

  // Fake Razorpay state
  const [razorpayOrder, setRazorpayOrder] = useState<RazorpayOrderInfo | null>(
    null
  );
  const [razorpayOpen, setRazorpayOpen] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<BookingReceipt | null>(null);

  const fetchShowSummary = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/api/shows/${encodeURIComponent(slug)}`);
      if (!res.ok) return;
      const data = await res.json();
      setShow(data.show);
      setSections(data.sections || []);
      if (!selectedSection && data.sections?.length > 0) {
        setSelectedSection(data.sections[0].sectionCode);
      }
    } catch {
      // Handled by UI state
    } finally {
      setLoadingShow(false);
    }
  }, [slug, selectedSection]);

  const fetchSectionSeats = useCallback(
    async (sectionCode: string) => {
      if (!sectionCode) return;
      setLoadingSeats(true);
      try {
        const res = await fetch(
          `${API_URL}/api/shows/${encodeURIComponent(slug)}/sections/${encodeURIComponent(sectionCode)}`
        );
        if (!res.ok) return;
        const data = await res.json();
        setSeats(data.seats || []);
      } finally {
        setLoadingSeats(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    fetchShowSummary();
  }, [fetchShowSummary]);

  useEffect(() => {
    if (selectedSection) {
      fetchSectionSeats(selectedSection);
    }
  }, [selectedSection, fetchSectionSeats]);

  // Join Virtual Waiting Room once authenticated and show is loaded
  useEffect(() => {
    if (!show || !token) return;
    let cancelled = false;
    let pollTimer: number | undefined;

    const checkOrJoin = async (isPoll = false) => {
      const endpoint = isPoll
        ? `${API_URL}/api/queue/${show.id}/status`
        : `${API_URL}/api/queue/${show.id}/join`;
      const res = await fetch(endpoint, {
        method: isPoll ? "GET" : "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && !cancelled) {
        logout();
        showToast("Session expired, please sign in again", "info");
        openAuthModal({ concertSlug: slug, concertTitle: show?.title });
        return;
      }
      if (!res.ok || cancelled) return;
      const status = await res.json();
      setQueueStatus(status);
      if (!status.admitted) {
        pollTimer = window.setTimeout(() => checkOrJoin(true), 1500);
      }
    };

    checkOrJoin(false).catch(() => {});

    return () => {
      cancelled = true;
      if (pollTimer) window.clearTimeout(pollTimer);
    };
  }, [show, token]);

  // Live SSE seat map updates
  useEffect(() => {
    if (!show) return;
    const es = new EventSource(
      `${API_URL}/api/shows/${encodeURIComponent(show.id)}/stream`
    );
    es.addEventListener("seat_update", (ev) => {
      try {
        const payload = JSON.parse(ev.data) as { sectionCodes?: string[] };
        fetchShowSummary();
        if (
          selectedSection &&
          payload.sectionCodes?.includes(selectedSection)
        ) {
          fetchSectionSeats(selectedSection);
        }
      } catch {
        // Ignore malformed SSE
      }
    });
    return () => es.close();
  }, [show, selectedSection, fetchShowSummary, fetchSectionSeats]);

  // Hold countdown ticker
  useEffect(() => {
    if (!activeHold) {
      setRemainingSec(0);
      return;
    }

    const updateTimer = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(activeHold.expiresAt).getTime() - Date.now()) / 1000)
      );
      setRemainingSec(diff);
      if (diff === 0) {
        setActiveHold(null);
        setRazorpayOpen(false);
        showToast("Seat hold expired", "info");
        if (selectedSection) fetchSectionSeats(selectedSection);
        fetchShowSummary();
      }
    };

    updateTimer();
    const id = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(id);
  }, [activeHold, selectedSection, fetchSectionSeats, fetchShowSummary, showToast]);

  const seatsByRow = useMemo(() => {
    const map = new Map<string, SeatItem[]>();
    for (const s of seats) {
      const list = map.get(s.rowLabel) || [];
      list.push(s);
      map.set(s.rowLabel, list);
    }
    return [...map.entries()];
  }, [seats]);

  const selectedSeatObjects = useMemo(
    () => seats.filter((s) => selectedSeatIds.includes(s.id)),
    [seats, selectedSeatIds]
  );

  const toggleSeat = (seat: SeatItem) => {
    if (activeHold) return;
    if (seat.status !== "AVAILABLE") return;

    setSelectedSeatIds((prev) => {
      if (prev.includes(seat.id)) {
        return prev.filter((id) => id !== seat.id);
      }
      if (prev.length >= 10) {
        showToast("Max 10 seats per booking", "info");
        return prev;
      }
      return [...prev, seat.id];
    });
  };

  const handleLockSeats = async () => {
    if (!show || !token || !queueStatus?.admissionToken) return;
    if (selectedSeatIds.length === 0) return;

    setLocking(true);
    try {
      const res = await fetch(`${API_URL}/api/holds`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-admission-token": queueStatus.admissionToken,
          "Idempotency-Key": `hold-${show.id}-${Date.now()}`,
        },
        body: JSON.stringify({
          showId: show.id,
          seatIds: selectedSeatIds,
          holdDurationSec: fastExpiryDemo ? 15 : 240,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        logout();
        showToast("Session expired, please sign in again", "info");
        openAuthModal({ concertSlug: slug, concertTitle: show?.title });
        return;
      }
      if (!res.ok) {
        showToast(data.error || "Could not lock seats", "error");
        fetchSectionSeats(selectedSection);
        return;
      }

      setActiveHold(data.hold);
      setSelectedSeatIds([]);
      showToast("Seats locked! Complete payment before timer ends", "success");
      fetchSectionSeats(selectedSection);
    } catch {
      showToast("Failed to lock seats", "error");
    } finally {
      setLocking(false);
    }
  };

  const handleReleaseHold = async () => {
    if (!activeHold || !token) return;
    await fetch(`${API_URL}/api/holds/${activeHold.holdId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
    setActiveHold(null);
    showToast("Hold released", "info");
    fetchSectionSeats(selectedSection);
    fetchShowSummary();
  };

  const handleProceedToPay = async () => {
    if (!activeHold || !token) return;
    try {
      const res = await fetch(`${API_URL}/api/payments/razorpay/order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": `order-${activeHold.holdId}`,
        },
        body: JSON.stringify({ holdId: activeHold.holdId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        logout();
        showToast("Session expired, please sign in again", "info");
        openAuthModal({ concertSlug: slug, concertTitle: show?.title });
        return;
      }
      if (!res.ok) {
        showToast(data.error || "Failed to start payment", "error");
        return;
      }
      setRazorpayOrder(data.order);
      setRazorpayOpen(true);
    } catch {
      showToast("Payment service unavailable", "error");
    }
  };

  const holdMins = String(Math.floor(remainingSec / 60)).padStart(2, "0");
  const holdSecs = String(remainingSec % 60).padStart(2, "0");

  return (
    <div className="min-h-screen flex flex-col bg-[#f5f5f5] pb-24">
      <StaticHeader />

      {/* Concert Sub-header */}
      <div className="bg-[#181a24] text-white border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href="/"
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white shrink-0"
              aria-label="Back to concerts"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold truncate">
                {show?.title || "Loading concert..."}
              </h1>
              {show && (
                <p className="text-xs text-gray-300 truncate">
                  {show.venue}, {show.city} •{" "}
                  {new Date(show.eventDate).toLocaleDateString("en-IN", {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                  })}
                </p>
              )}
            </div>
          </div>

          {activeHold && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-semibold self-start sm:self-auto">
              <Clock className="w-3.5 h-3.5" />
              <span>Hold expires in {holdMins}:{holdSecs}</span>
            </div>
          )}
        </div>
      </div>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6">
        {loadingShow ? (
          <div className="bg-white rounded-xl p-10 text-center text-sm text-gray-500 border border-gray-200">
            Loading stadium layout...
          </div>
        ) : !show ? (
          <div className="bg-white rounded-xl p-8 text-center border border-gray-200 max-w-md mx-auto mt-6">
            <h2 className="text-lg font-bold text-gray-900">
              Booking Server Unavailable
            </h2>
            <p className="text-xs text-gray-500 mt-1 mb-5">
              Could not load concert seats. Make sure the backend API is running on{" "}
              <code className="font-mono">{API_URL}</code>.
            </p>
            <button
              type="button"
              onClick={() => {
                setLoadingShow(true);
                fetchShowSummary();
              }}
              className="px-5 py-2 rounded-lg bg-[#f84464] hover:bg-[#e03353] text-white text-xs font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : !user || !token ? (
          <div className="bg-white rounded-xl p-8 text-center border border-gray-200 max-w-md mx-auto mt-6">
            <Lock className="w-8 h-8 text-[#f84464] mx-auto mb-3" />
            <h2 className="text-lg font-bold text-gray-900">
              Sign in to book seats
            </h2>
            <p className="text-xs text-gray-500 mt-1 mb-5">
              Continue with Google to enter the live booking queue.
            </p>
            <button
              type="button"
              onClick={() =>
                openAuthModal({ concertSlug: slug, concertTitle: show?.title })
              }
              className="px-5 py-2.5 rounded-lg bg-[#f84464] hover:bg-[#e03353] text-white text-sm font-semibold cursor-pointer"
            >
              Continue with Google
            </button>
          </div>
        ) : queueStatus && !queueStatus.admitted ? (
          /* Virtual Waiting Room Screen */
          <div className="bg-white rounded-xl p-8 text-center border border-gray-200 max-w-md mx-auto mt-6 shadow-xs">
            <Users className="w-10 h-10 text-[#f84464] mx-auto mb-3 animate-pulse" />
            <h2 className="text-lg font-bold text-gray-900">
              You are in the Virtual Waiting Room
            </h2>
            <p className="text-xs text-gray-500 mt-1">
              Queue Position:{" "}
              <strong className="text-gray-900">#{queueStatus.position}</strong>{" "}
              of {queueStatus.totalInQueue}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              Estimated wait: ~{queueStatus.estimatedWaitSec}s
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left: Stadium Sections (20 Sections) */}
            <aside className="lg:col-span-4 space-y-3">
              <div className="bg-white rounded-xl border border-gray-200 p-4">
                <h2 className="text-sm font-bold text-[#111827] mb-3">
                  Select Stadium Section
                </h2>
                <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
                  {sections.map((sec) => {
                    const active = sec.sectionCode === selectedSection;
                    return (
                      <button
                        key={sec.sectionCode}
                        type="button"
                        onClick={() => {
                          if (!activeHold) {
                            setSelectedSection(sec.sectionCode);
                            setSelectedSeatIds([]);
                          }
                        }}
                        disabled={Boolean(activeHold) && !active}
                        className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors flex items-center justify-between gap-2 cursor-pointer disabled:opacity-50 ${
                          active
                            ? "border-[#f84464] bg-[#f84464]/5"
                            : "border-gray-200 hover:border-gray-300 bg-white"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-[#111827]">
                              {sec.sectionName}
                            </span>
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                              {sec.tier}
                            </span>
                          </div>
                          <p className="text-[11px] text-gray-500 mt-0.5">
                            {sec.availableCount} / {sec.totalSeats} free
                          </p>
                        </div>
                        <span className="text-xs font-bold text-[#111827] shrink-0">
                          ₹{sec.priceInr.toLocaleString("en-IN")}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </aside>

            {/* Right: BookMyShow-Style Seat Boxes */}
            <section className="lg:col-span-8 bg-white rounded-xl border border-gray-200 p-4 sm:p-5">
              {/* Stage & Legend */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-gray-100">
                <div className="text-xs font-bold text-[#111827]">
                  Section {selectedSection}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-gray-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded border border-emerald-500 bg-white inline-block" />
                    Available
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-emerald-600 inline-block" />
                    Selected
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-amber-400 inline-block" />
                    Held
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded bg-gray-300 inline-block" />
                    Sold
                  </span>
                </div>
              </div>

              {/* Curved Stage Banner */}
              <div className="my-4 mx-auto max-w-md text-center">
                <div className="h-2 rounded-t-full bg-gradient-to-r from-gray-200 via-[#f84464]/50 to-gray-200" />
                <p className="text-[10px] tracking-[0.25em] uppercase text-gray-400 font-semibold mt-1">
                  Stage This Way
                </p>
              </div>

              {loadingSeats ? (
                <div className="py-16 text-center text-xs text-gray-500">
                  Loading seats...
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[420px] overflow-y-auto py-2">
                  <div className="inline-block min-w-full space-y-1.5">
                    {seatsByRow.map(([rowLabel, rowSeats]) => (
                      <div key={rowLabel} className="flex items-center gap-2">
                        <span className="w-7 text-[11px] font-bold text-gray-400 shrink-0 text-right">
                          {rowLabel}
                        </span>
                        <div className="flex items-center gap-1">
                          {rowSeats.map((seat) => {
                            const isSelected = selectedSeatIds.includes(seat.id);
                            const isMineHeld = activeHold?.seats.some(
                              (hs) => hs.id === seat.id
                            );

                            let boxClass =
                              "border border-emerald-500 text-emerald-700 bg-white hover:bg-emerald-50 cursor-pointer";
                            if (isSelected || isMineHeld) {
                              boxClass =
                                "border border-emerald-600 bg-emerald-600 text-white font-bold cursor-pointer";
                            } else if (
                              seat.status === "HELD" ||
                              seat.status === "CONFIRMING"
                            ) {
                              boxClass =
                                "border border-amber-400 bg-amber-300/80 text-amber-900 cursor-not-allowed";
                            } else if (seat.status === "SOLD") {
                              boxClass =
                                "border border-gray-200 bg-gray-200 text-gray-400 cursor-not-allowed";
                            }

                            return (
                              <button
                                key={seat.id}
                                type="button"
                                disabled={
                                  seat.status !== "AVAILABLE" ||
                                  Boolean(activeHold)
                                }
                                onClick={() => toggleSeat(seat)}
                                title={`${seat.sectionCode} ${seat.rowLabel}${seat.seatNumber} • ₹${seat.priceInr}`}
                                className={`w-6 h-6 text-[10px] rounded-[4px] flex items-center justify-center transition-colors shrink-0 ${boxClass}`}
                              >
                                {seat.seatNumber}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {lastReceipt && (
                <div className="mt-4 rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 flex items-center justify-between">
                  <span>
                    Latest booking confirmed:{" "}
                    <strong>{lastReceipt.razorpayPaymentId}</strong>
                  </span>
                  <span className="font-semibold">
                    ₹{lastReceipt.totalAmountInr.toLocaleString("en-IN")}
                  </span>
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Bottom Sticky Hold & Checkout Bar */}
      {(selectedSeatObjects.length > 0 || activeHold) && (
        <div className="fixed inset-x-0 bottom-0 z-40 bg-white border-t border-gray-200 shadow-[0_-4px_20px_rgba(0,0,0,0.08)]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {activeHold ? (
              <>
                <div className="text-xs sm:text-sm">
                  <span className="font-bold text-[#111827]">
                    {activeHold.seats.length} seat
                    {activeHold.seats.length > 1 ? "s" : ""} locked
                  </span>{" "}
                  <span className="text-gray-500">
                    (
                    {activeHold.seats
                      .map((s) => `${s.rowLabel}${s.seatNumber}`)
                      .join(", ")}
                    )
                  </span>
                  <span className="ml-2 font-bold text-[#f84464]">
                    ₹{activeHold.totalAmountInr.toLocaleString("en-IN")}
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleReleaseHold}
                    className="px-3.5 py-2 rounded-lg border border-gray-300 text-xs font-semibold text-gray-700 hover:bg-gray-50 cursor-pointer"
                  >
                    Release
                  </button>
                  <button
                    type="button"
                    onClick={handleProceedToPay}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-[#f84464] hover:bg-[#e03353] text-white text-xs sm:text-sm font-semibold shadow-sm cursor-pointer"
                  >
                    <Ticket className="w-4 h-4" />
                    <span>Pay via Razorpay</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm">
                  <span className="font-bold text-[#111827]">
                    {selectedSeatObjects.length} selected:
                  </span>
                  <span className="text-gray-600">
                    {selectedSeatObjects
                      .map((s) => `${s.rowLabel}${s.seatNumber}`)
                      .join(", ")}
                  </span>
                  <span className="font-bold text-[#111827]">
                    ₹
                    {selectedSeatObjects
                      .reduce((sum, s) => sum + s.priceInr, 0)
                      .toLocaleString("en-IN")}
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fastExpiryDemo}
                      onChange={(e) => setFastExpiryDemo(e.target.checked)}
                      className="accent-[#f84464]"
                    />
                    <span>15s expiry demo</span>
                  </label>
                </div>
                <button
                  type="button"
                  disabled={locking}
                  onClick={handleLockSeats}
                  className="px-5 py-2.5 rounded-lg bg-[#f84464] hover:bg-[#e03353] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold shadow-sm cursor-pointer"
                >
                  {locking ? "Locking Seats..." : "Lock Seats"}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {token && (
        <RazorpayDummyModal
          open={razorpayOpen}
          order={razorpayOrder}
          remainingSec={remainingSec}
          token={token}
          concertTitle={show?.title || "Live Concert"}
          onClose={() => setRazorpayOpen(false)}
          onConfirmed={(receipt) => {
            setLastReceipt(receipt);
            setActiveHold(null);
            fetchShowSummary();
            if (selectedSection) fetchSectionSeats(selectedSection);
          }}
          onFailedOrExpired={() => {
            setActiveHold(null);
            fetchShowSummary();
            if (selectedSection) fetchSectionSeats(selectedSection);
          }}
        />
      )}
    </div>
  );
}
