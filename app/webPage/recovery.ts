const REOPEN_GAP_MS = 30_000;

// A WebView whose page process ended is opened again by itself, unless that already happened
// moments ago. Then the page is likely ending its own process, and opening it again would loop.
export function reopensByItself(lastReopenedAt: number | undefined, now: number): boolean {
  return lastReopenedAt === undefined || now - lastReopenedAt >= REOPEN_GAP_MS;
}
