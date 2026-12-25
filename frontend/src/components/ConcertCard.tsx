"use client";

import { useRouter } from "next/navigation";
import type { ConcertCardItem } from "@/data/concerts";
import { useAuth } from "./AuthProvider";

interface ConcertCardProps {
  concert: ConcertCardItem;
}

export function ConcertCard({ concert }: ConcertCardProps) {
  const router = useRouter();
  const { token, openAuthModal } = useAuth();

  const handleBookClick = () => {
    if (token) {
      router.push(`/concerts/${concert.slug}`);
      return;
    }

    openAuthModal({
      concertSlug: concert.slug,
      concertTitle: concert.title,
    });
  };

  return (
    <div
      onClick={handleBookClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleBookClick();
        }
      }}
      className="group cursor-pointer rounded-xl bg-white overflow-hidden border border-gray-200 shadow-xs hover:shadow-xl transition-all duration-300 flex flex-col focus:outline-none focus:ring-2 focus:ring-[#f84464]"
    >
      {/* Upper Poster Div + On-Hover Book Tickets Button */}
      <div className="relative aspect-[3/4] w-full overflow-hidden bg-[#0e1017]">
        <img
          src={concert.posterUrl}
          alt={concert.title}
          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
        />

        {/* On-Hover Overlay Button */}
        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center p-4">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleBookClick();
            }}
            className="bg-[#f84464] hover:bg-[#e03353] text-white font-semibold text-sm px-5 py-2.5 rounded-lg shadow-lg transform translate-y-1.5 group-hover:translate-y-0 transition-all duration-200 cursor-pointer"
          >
            Book Tickets
          </button>
        </div>
      </div>

      {/* Small Description Section */}
      <div className="p-4 flex flex-col gap-1">
        <h3 className="font-semibold text-[15px] text-[#111827] leading-snug line-clamp-1 group-hover:text-[#f84464] transition-colors">
          {concert.title}
        </h3>
        <p className="text-xs text-gray-500 line-clamp-1">
          {concert.venue}, {concert.city} • {concert.dateLabel}
        </p>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#111827]">
            ₹{concert.priceFromInr.toLocaleString("en-IN")} onwards
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleBookClick();
            }}
            className="sm:hidden text-xs font-semibold text-[#f84464]"
          >
            Book Tickets →
          </button>
        </div>
      </div>
    </div>
  );
}
