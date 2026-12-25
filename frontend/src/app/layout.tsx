import type { Metadata } from "next";
import "./globals.css";
import { ToastProvider } from "@/components/Toaster";
import { AuthProvider } from "@/components/AuthProvider";

export const metadata: Metadata = {
  title: "TicketPulse — Book Live Concert Tickets",
  description:
    "High-concurrency live concert ticket booking powered by atomic seat holds.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#f5f5f5] text-[#1f2533]">
        <ToastProvider>
          <AuthProvider>{children}</AuthProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
