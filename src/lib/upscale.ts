export const frameRates = [30, 60, 75, 90, 120, 144, 165, 240];

export function targetFps(value: string | null) {
  const fps = Number(value);
  return frameRates.includes(fps) ? fps : 60;
}
