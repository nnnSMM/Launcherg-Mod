export type PlayHeatmapSource = {
  playDate: string;
  playTimeSeconds: number;
};

export type RgbColor = {
  r: number;
  g: number;
  b: number;
};

export type PlayHeatmapDay = {
  date: string;
  seconds: number;
  level: number;
  weekIndex: number;
  weekday: number;
  isToday: boolean;
  isFuture: boolean;
  isOutsideRange: boolean;
};

export type PlayHeatmapMonth = {
  label: string;
  weekIndex: number;
};

export type PlayHeatmap = {
  days: PlayHeatmapDay[];
  months: PlayHeatmapMonth[];
  weekCount: number;
  totalSeconds: number;
  activeDays: number;
  activeWeeks: number;
  maxDailySeconds: number;
  longestStreakDays: number;
};

const DEFAULT_WEEK_COUNT = 53;
const DAYS_IN_WEEK = 7;

export const fallbackHeatmapColor: RgbColor = {
  r: 96,
  g: 165,
  b: 250,
};

const startOfLocalDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

export const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

export const formatLocalDateKey = (date: Date) => {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
};

export const parseLocalDateKey = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }

  return new Date(year, month - 1, day);
};

export const buildPlayHeatmap = (
  source: PlayHeatmapSource[],
  today = new Date(),
  weekCount = DEFAULT_WEEK_COUNT,
): PlayHeatmap => {
  const normalizedToday = startOfLocalDay(today);
  const currentWeekStart = addDays(normalizedToday, -normalizedToday.getDay());
  const firstDate = addDays(currentWeekStart, -(weekCount - 1) * DAYS_IN_WEEK);
  const lastDate = addDays(firstDate, weekCount * DAYS_IN_WEEK - 1);

  return buildPlayHeatmapInRange(
    source,
    normalizedToday,
    firstDate,
    lastDate,
    firstDate,
    weekCount,
  );
};

export const buildPlayHeatmapForYear = (
  source: PlayHeatmapSource[],
  year: number,
  today = new Date(),
): PlayHeatmap => {
  const normalizedToday = startOfLocalDay(today);
  const rangeStart = new Date(year, 0, 1);
  const rangeEnd = new Date(year, 11, 31);
  const firstDate = addDays(rangeStart, -rangeStart.getDay());
  const lastDate = addDays(rangeEnd, DAYS_IN_WEEK - 1 - rangeEnd.getDay());
  const dayCount =
    Math.round((lastDate.getTime() - firstDate.getTime()) / 86_400_000) + 1;
  const weekCount = Math.ceil(dayCount / DAYS_IN_WEEK);

  return buildPlayHeatmapInRange(
    source,
    normalizedToday,
    rangeStart,
    rangeEnd,
    firstDate,
    weekCount,
  );
};

export const getPlayHeatmapYears = (
  source: PlayHeatmapSource[],
  today = new Date(),
) => {
  const currentYear = today.getFullYear();
  const years = new Set<number>([currentYear]);
  for (const row of source) {
    const date = parseLocalDateKey(row.playDate);
    if (date && date.getFullYear() <= currentYear) {
      years.add(date.getFullYear());
    }
  }
  return [...years].sort((a, b) => b - a);
};

const buildPlayHeatmapInRange = (
  source: PlayHeatmapSource[],
  normalizedToday: Date,
  rangeStart: Date,
  rangeEnd: Date,
  firstDate: Date,
  weekCount: number,
): PlayHeatmap => {
  const secondsByDate = new Map<string, number>();

  for (const row of source) {
    const date = parseLocalDateKey(row.playDate);
    if (!date) continue;

    const key = formatLocalDateKey(date);
    const seconds = Math.max(0, Math.floor(row.playTimeSeconds));
    secondsByDate.set(key, (secondsByDate.get(key) ?? 0) + seconds);
  }

  const todayKey = formatLocalDateKey(normalizedToday);
  const days = Array.from({ length: weekCount * DAYS_IN_WEEK }, (_, index) => {
    const date = addDays(firstDate, index);
    const key = formatLocalDateKey(date);
    const isFuture = date.getTime() > normalizedToday.getTime();
    const isOutsideRange =
      date.getTime() < rangeStart.getTime() || date.getTime() > rangeEnd.getTime();
    return {
      date: key,
      seconds: isFuture || isOutsideRange ? 0 : secondsByDate.get(key) ?? 0,
      level: 0,
      weekIndex: Math.floor(index / DAYS_IN_WEEK),
      weekday: date.getDay(),
      isToday: key === todayKey,
      isFuture,
      isOutsideRange,
    };
  });

  const maxDailySeconds = days.reduce((max, day) => Math.max(max, day.seconds), 0);
  const activeWeeks = new Set<number>();
  const months: PlayHeatmapMonth[] = [];
  let previousMonthKey = "";
  let totalSeconds = 0;
  let activeDays = 0;
  let longestStreakDays = 0;
  let currentStreakDays = 0;
  for (const day of days) {
    day.level = day.seconds <= 0 || maxDailySeconds <= 0
      ? 0
      : Math.max(1, Math.ceil((day.seconds / maxDailySeconds) * 5));
    totalSeconds += day.seconds;
    if (day.seconds > 0) {
      activeDays++;
      activeWeeks.add(day.weekIndex);
      currentStreakDays += 1;
      longestStreakDays = Math.max(longestStreakDays, currentStreakDays);
    } else {
      currentStreakDays = 0;
    }
    if (day.isOutsideRange) continue;
    const monthKey = day.date.slice(0, 7);
    if (monthKey === previousMonthKey) continue;
    const date = parseLocalDateKey(day.date);
    if (!date) continue;
    const month = { label: `${date.getMonth() + 1}月`, weekIndex: day.weekIndex };
    if (months.at(-1)?.weekIndex === day.weekIndex) months[months.length - 1] = month;
    else months.push(month);
    previousMonthKey = monthKey;
  }

  return {
    days,
    months,
    weekCount,
    totalSeconds,
    activeDays,
    activeWeeks: activeWeeks.size,
    maxDailySeconds,
    longestStreakDays,
  };
};

const HISTOGRAM_BLOCKS = 8;

export const calculateDominantColorFromImageData = (
  data: ArrayLike<number>,
  mode: "heatmap" | "cover" = "heatmap",
  width = 0,
): RgbColor | null => {
  interface PixelInfo {
    r: number;
    g: number;
    b: number;
    hue: number;
    w: number;
  }
  const pixels: PixelInfo[] = [];
  // 表紙は色相環上で近い色をまとめる。中心から20度以内を主に拾い、40度で重みをゼロにする。
  function affinity(distance: number) {
    return Math.max(0, 1 - (distance / 40) ** 2);
  }

  // 上下左右より鮮やかな画素を加点する。画像の端や透明な余白は対比に使わない。
  const stride = width * 4;
  function neighborChroma(i: number, fallback: number) {
    if (!data[i + 3]) return fallback;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  }

  // 色相の粗い分布を把握するための36ビン（10度刻み）の細粒度ヒストグラム
  const fineHistogram = new Float64Array(36);
  let totalWeight = 0;

  for (let i = 0; i + 3 < data.length; i += 4) {
    const alpha = data[i + 3] / 255;
    if (alpha <= 0) continue;

    const r = data[i]     / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lightness = (max + min) / 2;
    const chroma = max - min;

    if (mode === "cover" && chroma < 0.07) continue;
    let hue = 0;
    if (chroma !== 0) {
      if (max === r) {
        hue = ((g - b) / chroma) % 6;
      } else if (max === g) {
        hue = (b - r) / chroma + 2;
      } else {
        hue = (r - g) / chroma + 4;
      }
      hue = Math.round(hue * 60);
      if (hue < 0) hue += 360;
    }

    // 表紙は低彩度のノイズを抑え、一定以上は面積と彩度に比例させる。
    let w = mode === "cover"
      ? alpha * chroma * Math.min(1, chroma / 0.22)
      : (lightness > 0.8 || lightness < 0.15) ? alpha * 0.5 : alpha;

    // ノイズ除外は加点前の面積と彩度で判定する。
    totalWeight += w;
    if (mode === "cover" && width > 0) {
      const x = i % stride;
      const surrounding = (
        (x ? neighborChroma(i - 4, chroma) : chroma) +
        (x + 4 < stride ? neighborChroma(i + 4, chroma) : chroma) +
        neighborChroma(i - stride, chroma) + neighborChroma(i + stride, chroma)
      ) / 4;
      w *= 1 + 10 * Math.max(0, chroma - surrounding);
    }

    pixels.push({ r: data[i], g: data[i + 1], b: data[i + 2], hue, w });

    const fineBin = Math.min(35, Math.floor(hue / 10));
    if (mode === "cover") {
      for (let bin = fineBin - 3; bin <= fineBin + 4; bin++) {
        fineHistogram[(bin + 36) % 36] += w * affinity(hue - bin * 10);
      }
    } else {
      fineHistogram[fineBin] += w;
    }
  }

  if (totalWeight <= 0 || pixels.length === 0) return null;
  // ほぼ無彩色の表紙で圧縮ノイズだけを拾わない。
  if (mode === "cover" && totalWeight < data.length / 4 * 0.008) return null;

  // 最もピクセルが多く集まっている（重みの大きい）支配的な色相ピーク P を探す
  let maxWeight = -1;
  let maxBin = 0;
  for (let bin = 0; bin < 36; bin++) {
    if (fineHistogram[bin] > maxWeight) {
      maxWeight = fineHistogram[bin];
      maxBin = bin;
    }
  }
  if (mode === "cover") {
    let r = 0, g = 0, b = 0;
    for (const pixel of pixels) {
      const delta = Math.abs(pixel.hue - maxBin * 10);
      const weight = pixel.w * affinity(Math.min(delta, 360 - delta));
      r += pixel.r * weight;
      g += pixel.g * weight;
      b += pixel.b * weight;
    }
    return { r: Math.round(r / maxWeight), g: Math.round(g / maxWeight), b: Math.round(b / maxWeight) };
  }
  const P = maxBin * 10 + 5; // ピーク色相ビンの中心角

  // ピーク色相 P がブロック0のど真ん中（22.5度付近）に来るように
  // ブロック境界の区切り位置を (P - 22.5) 度シフトする
  const shift = P - 22.5;

  // シフトされた境界に基づいて8ブロックに分類・累積
  const blockSumR = new Float64Array(HISTOGRAM_BLOCKS);
  const blockSumG = new Float64Array(HISTOGRAM_BLOCKS);
  const blockSumB = new Float64Array(HISTOGRAM_BLOCKS);
  const blockWeight = new Float64Array(HISTOGRAM_BLOCKS);

  for (const p of pixels) {
    const shiftedHue = (p.hue - shift + 360) % 360;
    const bin = Math.min(HISTOGRAM_BLOCKS - 1, Math.floor(shiftedHue / 45));

    blockSumR[bin]   += p.r * p.w;
    blockSumG[bin]   += p.g * p.w;
    blockSumB[bin]   += p.b * p.w;
    blockWeight[bin] += p.w;
  }

  let cumulative = 0;
  let selected = HISTOGRAM_BLOCKS - 1;
  for (let bin = 0; bin < HISTOGRAM_BLOCKS; bin++) {
    cumulative += blockWeight[bin];
    if (cumulative >= totalWeight / 2) {
      selected = bin;
      break;
    }
  }
  const weight = blockWeight[selected];
  const average = (sum: Float64Array) => weight > 0 ? Math.round(sum[selected] / weight) : 0;
  return { r: average(blockSumR), g: average(blockSumG), b: average(blockSumB) };
};

export const heatmapColorForLevel = (baseColor: RgbColor, level: number) => {
  if (level <= 0) {
    return "#161b22";
  }

  const alphaByLevel = [0, 0.26, 0.42, 0.58, 0.76, 0.95];
  const alpha = alphaByLevel[Math.min(5, level)] ?? alphaByLevel[5];
  return `rgba(${baseColor.r}, ${baseColor.g}, ${baseColor.b}, ${alpha})`;
};
