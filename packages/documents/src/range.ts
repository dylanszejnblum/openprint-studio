/** Parse 1-based PDF page selections like "1-3,5,8-10" into sorted unique page numbers. */
export function parsePageRange(spec: string | undefined, totalPages: number): number[] {
  if (!Number.isInteger(totalPages) || totalPages <= 0) return [];
  const trimmed = (spec ?? "").trim().toLowerCase();
  if (!trimmed || trimmed === "all" || trimmed === "*") {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set<number>();
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (range) {
      const start = parseInt(range[1], 10);
      const end = parseInt(range[2], 10);
      if (start < 1 || end < 1) throw new RangeError(`Page numbers start at 1: "${token}"`);
      const from = Math.min(start, end);
      const to = Math.max(start, end);
      const clampedTo = Math.min(to, totalPages);
      if (from > totalPages) throw new RangeError(`Page ${from} is beyond the document (${totalPages} pages)`);
      for (let p = from; p <= clampedTo; p++) pages.add(p);
      continue;
    }
    if (/^\d+$/.test(token)) {
      const page = parseInt(token, 10);
      if (page < 1 || page > totalPages) throw new RangeError(`Page ${page} is out of range (1-${totalPages})`);
      pages.add(page);
      continue;
    }
    throw new RangeError(`Invalid page selection "${token}"`);
  }
  return Array.from(pages).sort((a, b) => a - b);
}

/** Convert page numbers to "1-3,5" for display. */
export function formatPageRange(pages: number[]): string {
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
  const parts: string[] = [];
  let start: number | null = null;
  let prev = 0;
  for (const page of sorted) {
    if (start === null) {
      start = page;
      prev = page;
    } else if (page === prev + 1) {
      prev = page;
    } else {
      parts.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = page;
      prev = page;
    }
  }
  if (start !== null) parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(",");
}
