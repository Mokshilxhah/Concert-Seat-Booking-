import { Router } from "express";
import {
  getSectionSeats,
  getSectionSummaries,
  getShowByIdOrSlug,
  listShows,
  subscribeSeatEvents,
} from "../services/seatMapService.js";

export const showsRouter = Router();

showsRouter.get("/", async (_req, res, next) => {
  try {
    const shows = await listShows();
    res.json({ shows });
  } catch (err) {
    next(err);
  }
});

showsRouter.get("/:showIdOrSlug", async (req, res, next) => {
  try {
    const show = await getShowByIdOrSlug(String(req.params.showIdOrSlug));
    if (!show) {
      res.status(404).json({ error: "Show not found" });
      return;
    }
    const { sections, cacheHit } = await getSectionSummaries(show.id);
    res.setHeader("X-Cache", cacheHit ? "HIT" : "MISS");
    res.json({ show, sections });
  } catch (err) {
    next(err);
  }
});

showsRouter.get("/:showIdOrSlug/sections/:sectionCode", async (req, res, next) => {
  try {
    const show = await getShowByIdOrSlug(String(req.params.showIdOrSlug));
    if (!show) {
      res.status(404).json({ error: "Show not found" });
      return;
    }
    const sectionCode = String(req.params.sectionCode).toUpperCase();
    const { seats, cacheHit } = await getSectionSeats(show.id, sectionCode);
    res.setHeader("X-Cache", cacheHit ? "HIT" : "MISS");
    res.json({ showId: show.id, sectionCode, seats });
  } catch (err) {
    next(err);
  }
});

showsRouter.get("/:showIdOrSlug/stream", async (req, res, next) => {
  try {
    const show = await getShowByIdOrSlug(String(req.params.showIdOrSlug));
    if (!show) {
      res.status(404).json({ error: "Show not found" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ showId: show.id })}\n\n`);

    const unsubscribe = subscribeSeatEvents(show.id, (event) => {
      res.write(`event: seat_update\ndata: ${JSON.stringify(event)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      res.write(": ping\n\n");
    }, 20_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  } catch (err) {
    next(err);
  }
});
