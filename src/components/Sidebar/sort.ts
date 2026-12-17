import type {
  CollectionElement,
  CollectionElementsWithLabel,
} from "@/lib/types";

export type SortOrder =
  `${(typeof SORT_ORDER_TYPES)[keyof typeof SORT_ORDER_TYPES]}-${(typeof SORT_ORDER_BY)[keyof typeof SORT_ORDER_BY]}`;

export const SORT_LABELS: { [key in SortOrder]: string } = {
  "gamename-asc": "タイトル(昇順)",
  "gamename-desc": "タイトル(降順)",
  "sellyear-asc": "発売年(昇順)",
  "sellyear-desc": "発売年",
  "brandname-asc": "ブランド名(昇順)",
  "brandname-desc": "ブランド名(降順)",
  "install-asc": "インストールした年(昇順)",
  "install-desc": "インストールした年",
  "last_play-asc": "最後に起動した年(昇順)",
  "last_play-desc": "最後に起動した年",
  "registered-asc": "登録した年(昇順)",
  "registered-desc": "登録した年",
} as const;

export const SORT_ORDER_TYPES = {
  GAMENAME: "gamename",
  SELLYEAR: "sellyear",
  BRANDNAME: "brandname",
  INSTALL: "install",
  LAST_PLAY: "last_play",
  REGISTERED: "registered",
} as const;
export const SORT_ORDER_BY = {
  ASC: "asc",
  DESC: "desc",
} as const;

const NULL_DATE = "不明";
const compareRuby = new Intl.Collator("ja").compare;

const dateFields = {
  install: "installAt",
  last_play: "lastPlayAt",
  registered: "registeredAt",
} as const;

function compareNames(a: CollectionElement, b: CollectionElement, name: "gamename" | "brandname") {
  const asciiA = a[name].charCodeAt(0) < 128;
  const asciiB = b[name].charCodeAt(0) < 128;
  if (asciiA !== asciiB) return asciiA ? -1 : 1;
  if (asciiA) return a[name].localeCompare(b[name]);
  const ruby = name === "gamename" ? "gamenameRuby" : "brandnameRuby";
  return compareRuby(a[ruby], b[ruby]);
}

export function sort(items: CollectionElement[], order: SortOrder): CollectionElementsWithLabel[] {
  const kind = Object.values(SORT_ORDER_TYPES).find(key => order.includes(key));
  const direction = order.includes(SORT_ORDER_BY.ASC) ? 1 : -1;
  if (!kind) return [{ label: "すべて", elements: items }];
  if (kind === "gamename") {
    const elements = items.slice().sort((a, b) => direction * compareNames(a, b, kind));
    return [{ label: "すべて", elements }];
  }

  const byBrand = kind === "brandname";
  const field = byBrand || kind === "sellyear" ? "sellday" : dateFields[kind];
  const groups = new Map<string, CollectionElementsWithLabel>();
  const times = new Map<CollectionElement, number>();
  for (const item of items) {
    const value = item[field];
    let label: string;
    if (field === "sellday") {
      label = byBrand ? item.brandname : item.sellday.split("-", 1)[0];
    } else {
      const date = value ? new Date(value) : null;
      label = date ? String(date.getFullYear()) : NULL_DATE;
      times.set(item, date?.getTime() ?? 0);
    }
    const group = groups.get(label);
    if (group) group.elements.push(item);
    else groups.set(label, { label, elements: [item] });
  }

  // ブランドの読みは入力の先頭作品で決まり、ブランド内は常に発売日昇順。
  const result = [...groups.values()].sort((a, b) => {
    if (byBrand) return direction * compareNames(a.elements[0], b.elements[0], "brandname");
    if (field !== "sellday") {
      if (a.label === NULL_DATE) return 1;
      if (b.label === NULL_DATE) return -1;
    }
    return direction * (Date.parse(a.label) - Date.parse(b.label));
  });
  const dateOrder = byBrand ? 1 : direction;
  for (const { elements } of result) {
    if (elements.length < 2) continue;
    if (field === "sellday") {
      for (const item of elements) times.set(item, Date.parse(item.sellday));
    }
    elements.sort((a, b) => dateOrder * (times.get(a)! - times.get(b)!));
  }
  return result;
}
