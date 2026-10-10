// Rows have a fixed accessible title/metadata area. Keep the mounted range
// bounded and clamp it after filters shrink a scrolled collection.
export const ORBIT_ROW_HEIGHT = 112;
export function calculateOrbitList(count: number, scroll: number, viewport: number) {
  if (count <= 0) return { totalHeight: 0, indices: [] as number[] };
  const first = Math.min(count - 1, Math.max(0, Math.floor(scroll / ORBIT_ROW_HEIGHT) - 1));
  const visibleCount = Math.ceil(Math.max(0, viewport) / ORBIT_ROW_HEIGHT) + 3;
  const end = Math.min(count, first + visibleCount);
  return { totalHeight: count * ORBIT_ROW_HEIGHT, indices: Array.from({ length: end - first }, (_, offset) => first + offset) };
}
