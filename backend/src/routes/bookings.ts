import { Router } from "express";
import { query } from "../db/client.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";

export const bookingsRouter = Router();

bookingsRouter.get("/", requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const userId = req.user!.id;

    const bookingsRes = await query<{
      id: string;
      show_id: string;
      show_title: string;
      venue: string;
      city: string;
      event_date: string;
      total_amount_paise: string;
      status: string;
      razorpay_order_id: string | null;
      razorpay_payment_id: string | null;
      created_at: string;
    }>(
      `SELECT
         b.id,
         b.show_id,
         s.title AS show_title,
         s.venue,
         s.city,
         s.event_date::text,
         b.total_amount_paise::text,
         b.status,
         b.razorpay_order_id,
         b.razorpay_payment_id,
         b.created_at::text
       FROM bookings b
       JOIN shows s ON s.id = b.show_id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC
       LIMIT 20`,
      [userId]
    );

    const bookingIds = bookingsRes.rows.map((b) => b.id);
    const seatsByBooking = new Map<
      string,
      Array<{
        id: number;
        sectionCode: string;
        rowLabel: string;
        seatNumber: number;
        priceInr: number;
      }>
    >();

    if (bookingIds.length > 0) {
      const seatRows = await query<{
        booking_id: string;
        seat_id: string;
        section_code: string;
        row_label: string;
        seat_number: number;
        price_inr: number;
      }>(
        `SELECT
           bs.booking_id,
           se.id::text AS seat_id,
           se.section_code,
           se.row_label,
           se.seat_number,
           se.price_inr
         FROM booked_seats bs
         JOIN seats se ON se.id = bs.seat_id
         WHERE bs.booking_id = ANY($1::uuid[])
         ORDER BY se.id ASC`,
        [bookingIds]
      );

      for (const r of seatRows.rows) {
        const list = seatsByBooking.get(r.booking_id) || [];
        list.push({
          id: Number(r.seat_id),
          sectionCode: r.section_code,
          rowLabel: r.row_label,
          seatNumber: Number(r.seat_number),
          priceInr: Number(r.price_inr),
        });
        seatsByBooking.set(r.booking_id, list);
      }
    }

    const bookings = bookingsRes.rows.map((b) => ({
      id: b.id,
      showId: b.show_id,
      showTitle: b.show_title,
      venue: b.venue,
      city: b.city,
      eventDate: b.event_date,
      totalAmountInr: Math.round(Number(b.total_amount_paise) / 100),
      status: b.status,
      razorpayOrderId: b.razorpay_order_id,
      razorpayPaymentId: b.razorpay_payment_id,
      createdAt: b.created_at,
      seats: seatsByBooking.get(b.id) || [],
    }));

    res.json({ bookings });
  } catch (err) {
    next(err);
  }
});
