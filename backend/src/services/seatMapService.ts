import { EventEmitter } from "node:events";
import { query } from "../db/client.js";
import { ensureShowSeatsSeeded } from "../db/seed.js";
import { getRedis, getSubscriberRedis, isRealRedisMode } from "../cache/redis.js";

export interface ShowDto {
  id: string;
  slug: string;
  title: string;
  artist: string;
  venue: string;
  city: string;
  eventDate: string;
  totalSeats: number;
}

export interface SectionSummaryDto {
  sectionCode: string;
  sectionName: string;
  tier: string;
  priceInr: number;
  totalSeats: number;
  availableCount: number;
  heldCount: number;
  soldCount: number;
}

export interface SeatDto {
  id: number;
  sectionCode: string;
  rowLabel: string;
  seatNumber: number;
  priceInr: number;
  status: "AVAILABLE" | "HELD" | "CONFIRMING" | "SOLD";
  holdExpiresAt: string | null;
}

export interface SeatStreamEvent {
  type: "HOLD_CREATED" | "HOLD_RELEASED" | "HOLDS_EXPIRED" | "SEATS_SOLD";
  showId: string;
  sectionCodes: string[];
  seatIds?: number[];
  timestamp: string;
}

const localBus = new EventEmitter();
localBus.setMaxListeners(500);

function summaryCacheKey(showId: string): string {
  return `seat_summary:${showId}`;
}

function sectionCacheKey(showId: string, sectionCode: string): string {
  return `seat_section:${showId}:${sectionCode}`;
}

function pubSubChannel(showId: string): string {
  return `seat_events:${showId}`;
}

export async function listShows(): Promise<ShowDto[]> {
  const res = await query<{
    id: string;
    slug: string;
    title: string;
    artist: string;
    venue: string;
    city: string;
    event_date: string;
    total_seats: number;
  }>(
    `SELECT id, slug, title, artist, venue, city, event_date::text, total_seats
     FROM shows
     ORDER BY event_date ASC`
  );

  return res.rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    artist: r.artist,
    venue: r.venue,
    city: r.city,
    eventDate: r.event_date,
    totalSeats: Number(r.total_seats),
  }));
}

export async function getShowByIdOrSlug(
  idOrSlug: string
): Promise<ShowDto | null> {
  const res = await query<{
    id: string;
    slug: string;
    title: string;
    artist: string;
    venue: string;
    city: string;
    event_date: string;
    total_seats: number;
  }>(
    `SELECT id, slug, title, artist, venue, city, event_date::text, total_seats
     FROM shows
     WHERE id = $1 OR slug = $1
     LIMIT 1`,
    [idOrSlug]
  );

  const r = res.rows[0];
  if (!r) return null;

  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    artist: r.artist,
    venue: r.venue,
    city: r.city,
    eventDate: r.event_date,
    totalSeats: Number(r.total_seats),
  };
}

export async function getSectionSummaries(
  showId: string
): Promise<{ sections: SectionSummaryDto[]; cacheHit: boolean }> {
  const redis = getRedis();
  const key = summaryCacheKey(showId);

  const cached = await redis.get(key);
  if (cached) {
    return {
      sections: JSON.parse(cached) as SectionSummaryDto[],
      cacheHit: true,
    };
  }

  await ensureShowSeatsSeeded(showId);

  const res = await query<{
    section_code: string;
    section_name: string;
    tier: string;
    price_inr: number;
    total_seats: string;
    available_count: string;
    held_count: string;
    sold_count: string;
  }>(
    `SELECT
       section_code,
       MIN(section_name) AS section_name,
       MIN(tier) AS tier,
       MIN(price_inr) AS price_inr,
       COUNT(*)::text AS total_seats,
       SUM(CASE WHEN status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at <= NOW()) THEN 1 ELSE 0 END)::text AS available_count,
       SUM(CASE WHEN (status = 'HELD' AND hold_expires_at > NOW()) OR status = 'CONFIRMING' THEN 1 ELSE 0 END)::text AS held_count,
       SUM(CASE WHEN status = 'SOLD' THEN 1 ELSE 0 END)::text AS sold_count
     FROM seats
     WHERE show_id = $1
     GROUP BY section_code
     ORDER BY MIN(price_inr) DESC, section_code ASC`,
    [showId]
  );

  const sections: SectionSummaryDto[] = res.rows.map((r) => ({
    sectionCode: r.section_code,
    sectionName: r.section_name,
    tier: r.tier,
    priceInr: Number(r.price_inr),
    totalSeats: Number(r.total_seats),
    availableCount: Number(r.available_count),
    heldCount: Number(r.held_count),
    soldCount: Number(r.sold_count),
  }));

  await redis.set(key, JSON.stringify(sections), "EX", 3);
  return { sections, cacheHit: false };
}

export async function getSectionSeats(
  showId: string,
  sectionCode: string
): Promise<{ seats: SeatDto[]; cacheHit: boolean }> {
  const redis = getRedis();
  const key = sectionCacheKey(showId, sectionCode);

  const cached = await redis.get(key);
  if (cached) {
    return { seats: JSON.parse(cached) as SeatDto[], cacheHit: true };
  }

  await ensureShowSeatsSeeded(showId);

  const res = await query<{
    id: string;
    section_code: string;
    row_label: string;
    seat_number: number;
    price_inr: number;
    effective_status: "AVAILABLE" | "HELD" | "CONFIRMING" | "SOLD";
    hold_expires_at: string | null;
  }>(
    `SELECT
       id::text,
       section_code,
       row_label,
       seat_number,
       price_inr,
       CASE
         WHEN status = 'HELD' AND hold_expires_at <= NOW() THEN 'AVAILABLE'
         ELSE status
       END AS effective_status,
       CASE
         WHEN status = 'HELD' AND hold_expires_at > NOW() THEN hold_expires_at::text
         ELSE NULL
       END AS hold_expires_at
     FROM seats
     WHERE show_id = $1 AND section_code = $2
     ORDER BY row_label ASC, seat_number ASC`,
    [showId, sectionCode]
  );

  const seats: SeatDto[] = res.rows.map((r) => ({
    id: Number(r.id),
    sectionCode: r.section_code,
    rowLabel: r.row_label,
    seatNumber: Number(r.seat_number),
    priceInr: Number(r.price_inr),
    status: r.effective_status,
    holdExpiresAt: r.hold_expires_at,
  }));

  await redis.set(key, JSON.stringify(seats), "EX", 3);
  return { seats, cacheHit: false };
}

export async function invalidateSeatCaches(
  showId: string,
  sectionCodes: string[]
): Promise<void> {
  const redis = getRedis();
  const uniqueSections = [...new Set(sectionCodes)];
  const keys = [
    summaryCacheKey(showId),
    ...uniqueSections.map((sc) => sectionCacheKey(showId, sc)),
  ];
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}

export async function publishSeatEvent(event: SeatStreamEvent): Promise<void> {
  localBus.emit(pubSubChannel(event.showId), event);
  if (isRealRedisMode()) {
    await getRedis()
      .publish(pubSubChannel(event.showId), JSON.stringify(event))
      .catch(() => {});
  }
}

export function subscribeSeatEvents(
  showId: string,
  handler: (event: SeatStreamEvent) => void
): () => void {
  const channel = pubSubChannel(showId);

  if (isRealRedisMode()) {
    const sub = getSubscriberRedis();
    const onMessage = (ch: string, msg: string) => {
      if (ch === channel) {
        try {
          handler(JSON.parse(msg) as SeatStreamEvent);
        } catch {
          // Ignore malformed event
        }
      }
    };
    sub.subscribe(channel).catch(() => {});
    sub.on("message", onMessage);
    return () => {
      sub.off("message", onMessage);
    };
  }

  localBus.on(channel, handler);
  return () => {
    localBus.off(channel, handler);
  };
}
