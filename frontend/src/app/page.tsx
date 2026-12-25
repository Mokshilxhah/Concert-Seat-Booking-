import { StaticHeader } from "@/components/StaticHeader";
import { ConcertCard } from "@/components/ConcertCard";
import { FEATURED_CONCERTS } from "@/data/concerts";

export default function LandingPage() {
  return (
    <div className="min-h-screen flex flex-col bg-[#f5f5f5]">
      {/* Black Static Header */}
      <StaticHeader />

      {/* Clean Hero Section Header */}
      <section className="bg-white border-b border-gray-200/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14 text-center">
          <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-[#111827]">
            Live Concerts, Reserved Fairly
          </h1>
          <p className="mt-2.5 text-sm sm:text-base text-gray-500 max-w-xl mx-auto">
            Pick a show below to lock your seats with zero double-booking.
          </p>
        </div>
      </section>

      {/* Colored Concert Containers (4 Max) */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 sm:gap-6">
          {FEATURED_CONCERTS.map((concert) => (
            <ConcertCard key={concert.id} concert={concert} />
          ))}
        </div>
      </main>

      {/* Black Static Footer */}
      <footer className="bg-black text-gray-400 text-xs py-5 border-t border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-1.5 text-center sm:text-left">
          <span className="font-semibold text-white">TicketPulse</span>
          <span>© 2026 TicketPulse. All rights reserved.</span>
        </div>
      </footer>
    </div>
  );
}
