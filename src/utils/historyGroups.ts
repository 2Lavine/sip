/**
 * [INPUT]: VisitHistoryItem list and optional reference timestamp
 * [OUTPUT]: Pure date-group buckets (today/yesterday/week/earlier), progress status labels, and progress fractions for visit history
 * [POS]: Shared pure helper used by ReadingHistoryPane and unit tests
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { VisitHistoryItem } from "../types";
import { formatClock } from "./format";

export type HistoryDateBucket = "today" | "yesterday" | "week" | "earlier";

export interface HistoryGroup<T extends { visitedAt: number }> {
  bucket: HistoryDateBucket;
  items: T[];
}

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function classifyHistoryBucket(
  visitedAt: number,
  nowMs: number = Date.now(),
): HistoryDateBucket {
  const todayStart = startOfLocalDay(nowMs);
  if (visitedAt >= todayStart) return "today";
  const yesterdayStart = todayStart - 86_400_000;
  if (visitedAt >= yesterdayStart) return "yesterday";
  const weekStart = todayStart - 6 * 86_400_000;
  if (visitedAt >= weekStart) return "week";
  return "earlier";
}

export function groupHistoryByDate<T extends { visitedAt: number }>(
  items: readonly T[],
  nowMs: number = Date.now(),
): HistoryGroup<T>[] {
  const order: HistoryDateBucket[] = ["today", "yesterday", "week", "earlier"];
  const map: Record<HistoryDateBucket, T[]> = {
    today: [],
    yesterday: [],
    week: [],
    earlier: [],
  };
  for (const item of items) {
    map[classifyHistoryBucket(item.visitedAt, nowMs)].push(item);
  }
  return order
    .filter((bucket) => map[bucket].length > 0)
    .map((bucket) => ({ bucket, items: map[bucket] }));
}

export function historyProgressFraction(item: VisitHistoryItem): number {
  if (item.completed) return 1;
  if ((item.kind === "podcast" || item.kind === "video") && item.durationSec > 0 && item.positionSec > 0) {
    return Math.min(0.99, Math.max(0.02, item.positionSec / item.durationSec));
  }
  if (item.kind === "book" && item.totalPages > 0 && item.page > 0) {
    return Math.min(0.99, Math.max(0.02, item.page / item.totalPages));
  }
  if (item.progress > 0) {
    return Math.min(0.99, Math.max(0.02, item.progress));
  }
  return 0;
}

export function historyStatusParts(item: VisitHistoryItem): {
  mode: "completed" | "progress" | "visited";
  key:
    | "read"
    | "listened"
    | "watched"
    | "finishedBook"
    | "readPct"
    | "bookPage"
    | "listenedAt"
    | "listenedAtTotal"
    | "watchedAt"
    | "watchedAtTotal"
    | "visited";
  percent?: number;
  page?: number;
  totalPages?: number;
  position?: string;
  duration?: string;
} {
  if (item.completed) {
    if (item.kind === "podcast") return { mode: "completed", key: "listened" };
    if (item.kind === "video") return { mode: "completed", key: "watched" };
    if (item.kind === "book") return { mode: "completed", key: "finishedBook" };
    return { mode: "completed", key: "read" };
  }
  if (item.kind === "podcast" && item.positionSec > 1) {
    if (item.durationSec > 0) {
      return {
        mode: "progress",
        key: "listenedAtTotal",
        position: formatClock(item.positionSec),
        duration: formatClock(item.durationSec),
      };
    }
    return { mode: "progress", key: "listenedAt", position: formatClock(item.positionSec) };
  }
  if (item.kind === "video" && item.positionSec > 1) {
    if (item.durationSec > 0) {
      return {
        mode: "progress",
        key: "watchedAtTotal",
        position: formatClock(item.positionSec),
        duration: formatClock(item.durationSec),
      };
    }
    return { mode: "progress", key: "watchedAt", position: formatClock(item.positionSec) };
  }
  if (item.kind === "book" && item.page > 0 && item.totalPages > 0) {
    return {
      mode: "progress",
      key: "bookPage",
      page: item.page,
      totalPages: item.totalPages,
    };
  }
  if (item.progress > 0.005) {
    const percent = Math.min(99, Math.max(1, Math.round(item.progress * 100)));
    return { mode: "progress", key: "readPct", percent };
  }
  return { mode: "visited", key: "visited" };
}
