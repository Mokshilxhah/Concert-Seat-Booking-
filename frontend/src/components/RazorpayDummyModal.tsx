"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  Landmark,
  ShieldCheck,
  Smartphone,
  Wallet,
  X,
} from "lucide-react";
import { useToast } from "./Toaster";

export interface RazorpayOrderInfo {
  orderId: string;
  bookingId: string;
  holdId: string;
  showId: string;
  amountPaise: number;
  currency: "INR";
  keyId: string;
  holdExpiresAt: string;
  seats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
    priceInr: number;
  }>;
}

export interface BookingReceipt {
  bookingId: string;
  showId: string;
  holdId: string;
  status: "CONFIRMED";
  paymentStatus: "CAPTURED";
  razorpayOrderId: string;
  razorpayPaymentId: string;
  method: string;
  totalAmountInr: number;
  seats: Array<{
    id: number;
    sectionCode: string;
    rowLabel: string;
    seatNumber: number;
    priceInr: number;
  }>;
}

interface RazorpayDummyModalProps {
  open: boolean;
  order: RazorpayOrderInfo | null;
  remainingSec: number;
  token: string;
  concertTitle: string;
  onClose: () => void;
  onConfirmed: (receipt: BookingReceipt) => void;
  onFailedOrExpired: () => void;
}

type PaymentMethod = "upi" | "card" | "netbanking" | "wallet";
type SimMode =
  | "normal"
  | "double_click"
  | "slow_delay"
  | "force_refund"
  | "fail_capture";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export function RazorpayDummyModal({
  open,
  order,
  remainingSec,
  token,
  concertTitle,
  onClose,
  onConfirmed,
  onFailedOrExpired,
}: RazorpayDummyModalProps) {
  const { showToast } = useToast();
  const [method, setMethod] = useState<PaymentMethod>("upi");
  const [upiId, setUpiId] = useState("ticketpulse@okhdfcbank");
  const [simMode, setSimMode] = useState<SimMode>("normal");
  const [showSim, setShowSim] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [outcome, setOutcome] = useState<
    | { kind: "receipt"; receipt: BookingReceipt; replayCount?: number }
    | { kind: "reversed"; message: string; paymentStatus?: string }
    | null
  >(null);

  if (!open || !order) return null;

  const amountInr = Math.round(order.amountPaise / 100);
  const mins = String(Math.floor(remainingSec / 60)).padStart(2, "0");
  const secs = String(remainingSec % 60).padStart(2, "0");

  const handlePay = async () => {
    setProcessing(true);
    setOutcome(null);

    const idemKey = `rzp-${order.orderId}-${Date.now()}`;
    const simulate =
      simMode === "slow_delay"
        ? { delayMs: 6000 }
        : simMode === "force_refund"
          ? { forcePreCapturedRace: true }
          : simMode === "fail_capture"
            ? { failCapture: true }
            : undefined;

    const sendAttempt = () =>
      fetch(`${API_URL}/api/payments/razorpay/authorize-and-confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          razorpayOrderId: order.orderId,
          method,
          simulate,
        }),
      });

    try {
      if (simMode === "double_click") {
        const [r1, r2] = await Promise.all([sendAttempt(), sendAttempt()]);
        const d1 = await r1.json().catch(() => ({}));
        const d2 = await r2.json().catch(() => ({}));
        if (r1.ok && d1.receipt) {
          const replayHeader =
            r2.headers.get("x-idempotent-replay") === "true" ||
            d1.receipt.bookingId === d2.receipt?.bookingId;
          setOutcome({
            kind: "receipt",
            receipt: d1.receipt as BookingReceipt,
            replayCount: replayHeader ? 2 : 1,
          });
          showToast("Charged once (idempotent replay)", "success");
          onConfirmed(d1.receipt as BookingReceipt);
          return;
        }
        setOutcome({
          kind: "reversed",
          message: d1.error || "Payment failed",
          paymentStatus: d1.paymentStatus,
        });
        showToast(d1.error || "Payment failed", "error");
        onFailedOrExpired();
        return;
      }

      const res = await sendAttempt();
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setOutcome({
          kind: "reversed",
          message: data.error || "Payment could not be completed",
          paymentStatus: data.paymentStatus,
        });
        showToast(data.error || "Payment failed", "error");
        onFailedOrExpired();
        return;
      }

      setOutcome({ kind: "receipt", receipt: data.receipt as BookingReceipt });
      showToast("Booking confirmed!", "success");
      onConfirmed(data.receipt as BookingReceipt);
    } catch {
      showToast("Payment request failed", "error");
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Razorpay Checkout"
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden border border-gray-200 max-h-[94vh] overflow-y-auto">
        {/* Authentic Razorpay-Style Navy Header */}
        <div className="bg-[#072654] text-white px-5 py-4 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-[#3395ff] text-[10px] font-bold tracking-wider uppercase">
                Razorpay Test
              </span>
              <span className="text-[11px] text-blue-200 font-mono">
                {order.orderId}
              </span>
            </div>
            <h2 className="text-base font-bold mt-1 line-clamp-1">
              {concertTitle}
            </h2>
            <p className="text-xs text-blue-200">
              {order.seats.length} ticket{order.seats.length > 1 ? "s" : ""} •{" "}
              <span className="font-semibold text-white">
                ₹{amountInr.toLocaleString("en-IN")}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment modal"
            className="p-1.5 rounded-lg text-blue-200 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Hold Expiry Banner */}
        {!outcome && (
          <div className="bg-amber-50 border-b border-amber-200 px-5 py-2 flex items-center justify-between text-xs text-amber-900">
            <span className="flex items-center gap-1.5 font-medium">
              <Clock className="w-3.5 h-3.5 text-amber-600" />
              Seat hold expires in
            </span>
            <span className="font-mono font-bold">
              {mins}:{secs}
            </span>
          </div>
        )}

        <div className="p-5">
          {outcome?.kind === "receipt" ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center">
                <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
                <h3 className="text-lg font-bold text-emerald-900">
                  Tickets Confirmed!
                </h3>
                <p className="text-xs text-emerald-700 mt-0.5">
                  Payment {outcome.receipt.razorpayPaymentId} captured
                </p>
                {outcome.replayCount === 2 && (
                  <p className="mt-2 inline-block px-2.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                    2 parallel clicks deduplicated • Charged once
                  </p>
                )}
              </div>

              <div className="rounded-lg border border-gray-200 p-3.5 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-gray-500">Booking ID</span>
                  <span className="font-mono font-semibold text-gray-900">
                    {outcome.receipt.bookingId.slice(0, 12)}...
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Seats</span>
                  <span className="font-semibold text-gray-900 text-right">
                    {outcome.receipt.seats
                      .map((s) => `${s.sectionCode} ${s.rowLabel}${s.seatNumber}`)
                      .join(", ")}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-gray-100">
                  <span className="text-gray-500">Total Paid</span>
                  <span className="font-bold text-sm text-gray-900">
                    ₹{outcome.receipt.totalAmountInr.toLocaleString("en-IN")}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="w-full py-2.5 rounded-lg bg-[#111827] text-white text-sm font-semibold hover:bg-black cursor-pointer"
              >
                Done
              </button>
            </div>
          ) : outcome?.kind === "reversed" ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 text-center">
                <AlertTriangle className="w-10 h-10 text-[#f84464] mx-auto mb-2" />
                <h3 className="text-base font-bold text-rose-900">
                  {outcome.paymentStatus
                    ? `Payment ${outcome.paymentStatus}`
                    : "Booking Not Completed"}
                </h3>
                <p className="text-xs text-rose-700 mt-1">{outcome.message}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-2.5 rounded-lg bg-[#f84464] hover:bg-[#e03353] text-white text-sm font-semibold cursor-pointer"
              >
                Pick Seats Again
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Payment Method Tabs */}
              <div className="grid grid-cols-4 gap-2 text-xs font-medium">
                {[
                  { id: "upi" as const, label: "UPI", icon: Smartphone },
                  { id: "card" as const, label: "Card", icon: CreditCard },
                  { id: "netbanking" as const, label: "Bank", icon: Landmark },
                  { id: "wallet" as const, label: "Wallet", icon: Wallet },
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = method === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setMethod(tab.id)}
                      className={`flex flex-col items-center gap-1 py-2.5 rounded-lg border transition-colors cursor-pointer ${
                        active
                          ? "border-[#3395ff] bg-blue-50 text-[#072654] font-semibold"
                          : "border-gray-200 text-gray-600 hover:bg-gray-50"
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Method Input Preview */}
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs">
                {method === "upi" && (
                  <div>
                    <label className="block font-semibold text-gray-700 mb-1">
                      UPI ID / VPA
                    </label>
                    <input
                      type="text"
                      value={upiId}
                      onChange={(e) => setUpiId(e.target.value)}
                      className="w-full px-3 py-2 rounded-md border border-gray-300 bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#3395ff]"
                    />
                  </div>
                )}
                {method === "card" && (
                  <p className="text-gray-600">
                    Test Visa •••• 4242 • Exp 12/29 • Authorize-then-Capture
                  </p>
                )}
                {method === "netbanking" && (
                  <p className="text-gray-600">
                    HDFC / ICICI / SBI Instant Netbanking (Test Mode)
                  </p>
                )}
                {method === "wallet" && (
                  <p className="text-gray-600">
                    Paytm / Amazon Pay Wallet (Test Mode)
                  </p>
                )}
              </div>

              {/* Collapsible Edge-Case Simulator */}
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowSim((v) => !v)}
                  className="w-full px-3.5 py-2 bg-gray-50 text-xs font-medium text-gray-700 flex items-center justify-between cursor-pointer"
                >
                  <span>Concurrency &amp; Race Test Mode</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${showSim ? "rotate-180" : ""}`}
                  />
                </button>
                {showSim && (
                  <div className="p-3 bg-white space-y-1.5 text-xs">
                    {[
                      { id: "normal" as const, label: "Normal (Auth → Confirm → Capture)" },
                      {
                        id: "double_click" as const,
                        label: "Simulate Double-Click (Idempotency)",
                      },
                      {
                        id: "slow_delay" as const,
                        label: "Simulate 6s Network Delay",
                      },
                      {
                        id: "force_refund" as const,
                        label: "Simulate Paid-No-Seat (Auto-Refund)",
                      },
                      {
                        id: "fail_capture" as const,
                        label: "Simulate Capture Failure (Auto-Void)",
                      },
                    ].map((opt) => (
                      <label
                        key={opt.id}
                        className="flex items-center gap-2 cursor-pointer text-gray-700"
                      >
                        <input
                          type="radio"
                          name="simMode"
                          checked={simMode === opt.id}
                          onChange={() => setSimMode(opt.id)}
                          className="accent-[#072654]"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={processing}
                onClick={handlePay}
                className="w-full py-3 rounded-lg bg-[#3395ff] hover:bg-[#1e83f0] disabled:opacity-60 text-white font-bold text-sm shadow-sm transition-colors cursor-pointer"
              >
                {processing
                  ? "Authorizing & Confirming Seats..."
                  : `Pay ₹${amountInr.toLocaleString("en-IN")}`}
              </button>

              <p className="flex items-center justify-center gap-1.5 text-[11px] text-gray-400">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                <span>2-Phase Payment: Auth → DB Lock → Capture</span>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
