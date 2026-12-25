"use client";

import { useEffect, useState } from "react";
import { Ticket, X } from "lucide-react";

interface BookingItem {
  id: string;
  showTitle: string;
  venue: string;
  city: string;
  totalAmountInr: number;
  status: string;
  razorpayPaymentId: string | null;
  createdAt: string;
  seats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
  }>;
}

interface MyTicketsModalProps {
  open: boolean;
  token: string;
  onClose: () => void;
}

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export function MyTicketsModal({ open, token, onClose }: MyTicketsModalProps) {
  const [bookings, setBookings] = useState<BookingItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !token) return;
    setLoading(true);
    fetch(`${API_URL}/api/bookings`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : { bookings: [] }))
      .then((data) => setBookings(data.bookings || []))
      .catch(() => setBookings([]))
      .finally(() => setLoading(false));
  }, [open, token]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="My Tickets"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-gray-200 overflow-hidden max-h-[85vh] flex flex-col"
      >
        <div className="bg-black text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Ticket className="w-4 h-4 text-[#f84464]" />
            <h2 className="text-base font-semibold">My Tickets</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tickets modal"
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 sm:p-5 overflow-y-auto space-y-3">
          {loading ? (
            <p className="text-xs text-gray-500 text-center py-8">
              Loading bookings...
            </p>
          ) : bookings.length === 0 ? (
            <p className="text-xs text-gray-500 text-center py-8">
              No bookings yet. Pick a concert to reserve seats!
            </p>
          ) : (
            bookings.map((b) => (
              <div
                key={b.id}
                className="rounded-xl border border-gray-200 p-3.5 text-xs space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-gray-900">{b.showTitle}</h3>
                    <p className="text-gray-500">
                      {b.venue}, {b.city}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded font-semibold text-[10px] ${
                      b.status === "CONFIRMED"
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {b.status}
                  </span>
                </div>
                {b.seats.length > 0 && (
                  <p className="text-gray-700 font-medium">
                    Seats:{" "}
                    {b.seats
                      .map((s) => `${s.sectionCode} ${s.rowLabel}${s.seatNumber}`)
                      .join(", ")}
                  </p>
                )}
                <div className="flex items-center justify-between pt-1.5 border-t border-gray-100 text-gray-500">
                  <span className="font-mono text-[11px]">
                    {b.razorpayPaymentId || "—"}
                  </span>
                  <span className="font-bold text-gray-900">
                    ₹{b.totalAmountInr.toLocaleString("en-IN")}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
