export interface ConcertCardItem {
  id: string;
  slug: string;
  title: string;
  venue: string;
  city: string;
  dateLabel: string;
  priceFromInr: number;
  posterUrl: string;
}

export const FEATURED_CONCERTS: ConcertCardItem[] = [
  {
    id: "show-hungrito-fest",
    slug: "hungrito-food-fest",
    title: "Hungrito Food Fest",
    venue: "Riverfront Grounds",
    city: "Ahmedabad",
    dateLabel: "Fri, 25 Dec onwards",
    priceFromInr: 499,
    posterUrl: "/posters/hungrito-food-fest.webp",
  },
  {
    id: "show-aandam-bhakti",
    slug: "aandam-bhakti-concert",
    title: "Aandam — Biggest Bhakti Concert",
    venue: "NSCI Dome, Worli",
    city: "Mumbai",
    dateLabel: "Sun, 27 Dec",
    priceFromInr: 999,
    posterUrl: "/posters/aandam-bhakti-concert.webp",
  },
  {
    id: "show-diljit-ludhiana",
    slug: "diljit-dosanjh-aura-ludhiana",
    title: "Diljit Dosanjh — Aura India Tour",
    venue: "PAU Grounds",
    city: "Ludhiana",
    dateLabel: "Thu, 31 Dec",
    priceFromInr: 2500,
    posterUrl: "/posters/diljit-aura-ludhiana.webp",
  },
  {
    id: "show-gar-ijaazat-ho",
    slug: "gar-ijaazat-ho-psycho-shayar",
    title: "Gar Ijaazat Ho ft. Psycho Shayar",
    venue: "Siri Fort Auditorium",
    city: "New Delhi",
    dateLabel: "Sat, 23 Jan",
    priceFromInr: 799,
    posterUrl: "/posters/gar-ijaazat-ho.webp",
  },
];
