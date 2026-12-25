import { initDatabase, query, withTransaction } from "./client.js";

export interface ShowSeedDefinition {
  id: string;
  slug: string;
  title: string;
  artist: string;
  venue: string;
  city: string;
  eventDate: string;
  tierPrices: {
    VIP: number;
    PLATINUM: number;
    GOLD: number;
    SILVER: number;
  };
}

export const SHOW_DEFINITIONS: ShowSeedDefinition[] = [
  {
    id: "show-hungrito-fest",
    slug: "hungrito-food-fest",
    title: "Hungrito Food Fest",
    artist: "30+ Live Artists",
    venue: "Riverfront Event Grounds",
    city: "Ahmedabad",
    eventDate: "2026-12-25T16:00:00+05:30",
    tierPrices: { VIP: 2499, PLATINUM: 1499, GOLD: 999, SILVER: 499 },
  },
  {
    id: "show-aandam-bhakti",
    slug: "aandam-bhakti-concert",
    title: "Aandam — Biggest Bhakti Concert",
    artist: "Shankar Mahadevan & Ensemble",
    venue: "NSCI Dome, Worli",
    city: "Mumbai",
    eventDate: "2026-12-27T18:30:00+05:30",
    tierPrices: { VIP: 4999, PLATINUM: 2999, GOLD: 1799, SILVER: 999 },
  },
  {
    id: "show-diljit-ludhiana",
    slug: "diljit-dosanjh-aura-ludhiana",
    title: "Diljit Dosanjh — Aura India Tour",
    artist: "Diljit Dosanjh",
    venue: "PAU Grounds",
    city: "Ludhiana",
    eventDate: "2026-12-31T19:00:00+05:30",
    tierPrices: { VIP: 12500, PLATINUM: 7500, GOLD: 4500, SILVER: 2500 },
  },
  {
    id: "show-gar-ijaazat-ho",
    slug: "gar-ijaazat-ho-psycho-shayar",
    title: "Gar Ijaazat Ho ft. Psycho Shayar",
    artist: "Psycho Shayar",
    venue: "Siri Fort Auditorium",
    city: "New Delhi",
    eventDate: "2027-01-23T19:30:00+05:30",
    tierPrices: { VIP: 2999, PLATINUM: 1999, GOLD: 1299, SILVER: 799 },
  },
];

interface SectionBlueprint {
  code: string;
  name: string;
  tier: "VIP" | "PLATINUM" | "GOLD" | "SILVER";
  priceInr: number;
  rows: number;
  seatsPerRow: number;
}

const inFlightSeeds = new Map<string, Promise<number>>();

function getDefaultPerSection(showId: string): number {
  if (process.env.SEED_ALL_50K === "true" || showId === "show-diljit-ludhiana") {
    return 2500;
  }
  return 250;
}

function buildStadiumSections(
  tierPrices: ShowSeedDefinition["tierPrices"],
  seatsPerSection = 2500
): SectionBlueprint[] {
  const tiers: Array<{
    prefix: string;
    label: string;
    tier: "VIP" | "PLATINUM" | "GOLD" | "SILVER";
    priceInr: number;
    count: number;
  }> = [
    { prefix: "VIP", label: "VIP Front Pit", tier: "VIP", priceInr: tierPrices.VIP, count: 2 },
    { prefix: "PLT", label: "Platinum Bowl", tier: "PLATINUM", priceInr: tierPrices.PLATINUM, count: 4 },
    { prefix: "GLD", label: "Gold Stand", tier: "GOLD", priceInr: tierPrices.GOLD, count: 6 },
    { prefix: "SLV", label: "Silver Upper", tier: "SILVER", priceInr: tierPrices.SILVER, count: 8 },
  ];

  const rows =
    seatsPerSection >= 2500
      ? 50
      : seatsPerSection >= 250
        ? 10
        : Math.max(1, Math.floor(seatsPerSection / 5));
  const seatsPerRow = Math.max(1, Math.floor(seatsPerSection / rows));

  const sections: SectionBlueprint[] = [];
  for (const t of tiers) {
    for (let i = 1; i <= t.count; i++) {
      sections.push({
        code: `${t.prefix}-${i}`,
        name: `${t.label} ${i}`,
        tier: t.tier,
        priceInr: t.priceInr,
        rows,
        seatsPerRow,
      });
    }
  }
  return sections;
}

function rowIndexToLabel(idx: number): string {
  if (idx < 26) return String.fromCharCode(65 + idx);
  const first = Math.floor(idx / 26) - 1;
  const second = idx % 26;
  return `${String.fromCharCode(65 + first)}${String.fromCharCode(65 + second)}`;
}

export async function seedShowMetadata(options?: {
  seatsPerSection?: number;
  onlyShowId?: string;
}): Promise<ShowSeedDefinition[]> {
  await initDatabase();

  const targetShows = options?.onlyShowId
    ? SHOW_DEFINITIONS.filter((s) => s.id === options.onlyShowId)
    : SHOW_DEFINITIONS;

  for (const show of targetShows) {
    const perSection = options?.seatsPerSection ?? getDefaultPerSection(show.id);
    const expectedTotal = 20 * perSection;

    await query(
      `INSERT INTO shows (id, slug, title, artist, venue, city, event_date, total_seats)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [
        show.id,
        show.slug,
        show.title,
        show.artist,
        show.venue,
        show.city,
        show.eventDate,
        expectedTotal,
      ]
    );
  }

  return targetShows;
}

export async function seedShowSeats(
  show: ShowSeedDefinition,
  seatsPerSection = 2500
): Promise<number> {
  const inflight = inFlightSeeds.get(show.id);
  if (inflight) return inflight;

  const task = (async () => {
    const existing = await query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM seats WHERE show_id = $1",
      [show.id]
    );
    const currentCount = Number(existing.rows[0]?.count ?? "0");
    if (currentCount > 0) {
      return currentCount;
    }

    const sections = buildStadiumSections(show.tierPrices, seatsPerSection);

    await withTransaction(async (tx) => {
      for (const sec of sections) {
        const showIds: string[] = [];
        const sectionCodes: string[] = [];
        const sectionNames: string[] = [];
        const tiers: string[] = [];
        const rowLabels: string[] = [];
        const seatNumbers: number[] = [];
        const prices: number[] = [];

        for (let r = 0; r < sec.rows; r++) {
          const rowLabel = rowIndexToLabel(r);
          for (let s = 1; s <= sec.seatsPerRow; s++) {
            showIds.push(show.id);
            sectionCodes.push(sec.code);
            sectionNames.push(sec.name);
            tiers.push(sec.tier);
            rowLabels.push(rowLabel);
            seatNumbers.push(s);
            prices.push(sec.priceInr);
          }
        }

        await tx.query(
          `INSERT INTO seats (
            show_id, section_code, section_name, tier, row_label, seat_number, price_inr
          )
          SELECT * FROM UNNEST(
            $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::int[]
          )
          ON CONFLICT (show_id, section_code, row_label, seat_number) DO NOTHING`,
          [
            showIds,
            sectionCodes,
            sectionNames,
            tiers,
            rowLabels,
            seatNumbers,
            prices,
          ]
        );
      }
    });

    const seededTotal = sections.reduce(
      (sum, sec) => sum + sec.rows * sec.seatsPerRow,
      0
    );
    await query("UPDATE shows SET total_seats = $2 WHERE id = $1", [
      show.id,
      seededTotal,
    ]);
    return seededTotal;
  })().finally(() => {
    inFlightSeeds.delete(show.id);
  });

  inFlightSeeds.set(show.id, task);
  return task;
}

export async function ensureShowSeatsSeeded(showId: string): Promise<void> {
  const show = SHOW_DEFINITIONS.find((s) => s.id === showId);
  if (!show) return;
  await seedShowSeats(show, getDefaultPerSection(show.id));
}

export async function seedDatabase(options?: {
  seatsPerSection?: number;
  onlyShowId?: string;
}): Promise<void> {
  const targetShows = await seedShowMetadata(options);
  for (const show of targetShows) {
    const perSection = options?.seatsPerSection ?? getDefaultPerSection(show.id);
    const seeded = await seedShowSeats(show, perSection);
    console.log(`Ready: ${show.slug} (${seeded} seats)`);
  }
}

const isDirectRun =
  process.argv[1] && process.argv[1].endsWith("seed.ts");
if (isDirectRun) {
  seedDatabase()
    .then(() => {
      console.log("Seed completed successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
