"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export interface CanvasSeatItem {
  id: number;
  sectionCode: string;
  rowLabel: string;
  seatNumber: number;
  priceInr: number;
  status: "AVAILABLE" | "HELD" | "CONFIRMING" | "SOLD";
}

interface CanvasSeatGridProps {
  seats: CanvasSeatItem[];
  selectedSeatIds: number[];
  heldByMeIds: number[];
  disabled: boolean;
  onToggleSeat: (seat: CanvasSeatItem) => void;
}

const SEAT_SIZE = 22;
const SEAT_GAP = 5;
const CELL = SEAT_SIZE + SEAT_GAP;
const LABEL_WIDTH = 34;
const PADDING_TOP = 12;
const PADDING_RIGHT = 16;
const PADDING_BOTTOM = 16;

export function CanvasSeatGrid({
  seats,
  selectedSeatIds,
  heldByMeIds,
  disabled,
  onToggleSeat,
}: CanvasSeatGridProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoveredSeat, setHoveredSeat] = useState<{
    seat: CanvasSeatItem;
    x: number;
    y: number;
  } | null>(null);

  const rows = useMemo(() => {
    const map = new Map<string, CanvasSeatItem[]>();
    for (const s of seats) {
      const arr = map.get(s.rowLabel) || [];
      arr.push(s);
      map.set(s.rowLabel, arr);
    }
    return [...map.entries()];
  }, [seats]);

  const maxCols = useMemo(
    () => rows.reduce((max, [, r]) => Math.max(max, r.length), 0),
    [rows]
  );

  const width = Math.max(320, LABEL_WIDTH + maxCols * CELL + PADDING_RIGHT);
  const height = Math.max(140, PADDING_TOP + rows.length * CELL + PADDING_BOTTOM);

  const selectedSet = useMemo(() => new Set(selectedSeatIds), [selectedSeatIds]);
  const mineHeldSet = useMemo(() => new Set(heldByMeIds), [heldByMeIds]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.clearRect(0, 0, width, height);
    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    rows.forEach(([rowLabel, rowSeats], rowIdx) => {
      const y = PADDING_TOP + rowIdx * CELL;

      // Row label on left
      ctx.fillStyle = "#9ca3af";
      ctx.textAlign = "right";
      ctx.fillText(rowLabel, LABEL_WIDTH - 8, y + SEAT_SIZE / 2);

      ctx.textAlign = "center";
      rowSeats.forEach((seat, colIdx) => {
        const x = LABEL_WIDTH + colIdx * CELL;
        const isSelected = selectedSet.has(seat.id) || mineHeldSet.has(seat.id);
        const isHovered = hoveredSeat?.seat.id === seat.id;

        let fill = "#ffffff";
        let stroke = "#10b981";
        let textColor = "#047857";

        if (isSelected) {
          fill = "#059669";
          stroke = "#047857";
          textColor = "#ffffff";
        } else if (seat.status === "HELD" || seat.status === "CONFIRMING") {
          fill = "#fcd34d";
          stroke = "#f59e0b";
          textColor = "#78350f";
        } else if (seat.status === "SOLD") {
          fill = "#e5e7eb";
          stroke = "#d1d5db";
          textColor = "#9ca3af";
        } else if (isHovered && !disabled) {
          fill = "#ecfdf5";
          stroke = "#059669";
        }

        ctx.beginPath();
        ctx.roundRect(x, y, SEAT_SIZE, SEAT_SIZE, 4);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = isHovered && seat.status === "AVAILABLE" ? 1.8 : 1;
        ctx.strokeStyle = stroke;
        ctx.stroke();

        ctx.fillStyle = textColor;
        ctx.fillText(String(seat.seatNumber), x + SEAT_SIZE / 2, y + SEAT_SIZE / 2 + 0.5);
      });
    });
  }, [rows, width, height, selectedSet, mineHeldSet, hoveredSeat, disabled]);

  const hitTestSeat = (clientX: number, clientY: number): CanvasSeatItem | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    if (x < LABEL_WIDTH || y < PADDING_TOP) return null;
    const colIdx = Math.floor((x - LABEL_WIDTH) / CELL);
    const rowIdx = Math.floor((y - PADDING_TOP) / CELL);

    const localX = (x - LABEL_WIDTH) % CELL;
    const localY = (y - PADDING_TOP) % CELL;
    if (localX > SEAT_SIZE || localY > SEAT_SIZE) return null;

    const row = rows[rowIdx];
    if (!row) return null;
    return row[1][colIdx] ?? null;
  };

  return (
    <div className="relative overflow-x-auto overflow-y-auto max-h-[430px] border border-gray-100 rounded-lg bg-white">
      <canvas
        ref={canvasRef}
        onMouseMove={(e) => {
          const hit = hitTestSeat(e.clientX, e.clientY);
          if (hit) {
            setHoveredSeat({
              seat: hit,
              x: e.nativeEvent.offsetX,
              y: e.nativeEvent.offsetY,
            });
          } else if (hoveredSeat) {
            setHoveredSeat(null);
          }
        }}
        onMouseLeave={() => setHoveredSeat(null)}
        onClick={(e) => {
          if (disabled) return;
          const hit = hitTestSeat(e.clientX, e.clientY);
          if (hit && hit.status === "AVAILABLE") {
            onToggleSeat(hit);
          }
        }}
        className={
          hoveredSeat && hoveredSeat.seat.status === "AVAILABLE" && !disabled
            ? "cursor-pointer block"
            : "cursor-default block"
        }
      />

      {hoveredSeat && (
        <div
          className="pointer-events-none fixed sm:absolute z-20 px-2.5 py-1 rounded bg-[#111827] text-white text-[11px] font-medium shadow-lg whitespace-nowrap"
          style={{
            left: Math.max(8, hoveredSeat.x - 36),
            top: Math.max(4, hoveredSeat.y - 34),
          }}
        >
          {hoveredSeat.seat.sectionCode} {hoveredSeat.seat.rowLabel}
          {hoveredSeat.seat.seatNumber} • ₹
          {hoveredSeat.seat.priceInr.toLocaleString("en-IN")} (
          {hoveredSeat.seat.status})
        </div>
      )}
    </div>
  );
}
