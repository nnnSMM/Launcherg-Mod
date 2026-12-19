import type { CollectionElement } from "@/lib/types";
import { PlayStatus } from "@/lib/types";
import {
  createWritable,
  readLocalStorageJson,
  writeLocalStorageJson,
} from "@/lib/utils";

export const ATTRIBUTES = {
  UNPLAYED: "unplayed",
  PLAYING: "playing",
  CLEARED: "cleared",
  INTERRUPTED: "interrupted",
  NUKIGE: "nukige",
  NOT_NUKIGE: "not_nukige",
  LIKE: "like",
  EXIST_PATH: "exist_path",
} as const;

export const ATTRIBUTE_LABELS: { [key in AttributeKey]: string } = {
  unplayed: "未プレイ",
  playing: "プレイ中",
  cleared: "クリア済み",
  interrupted: "中断",
  nukige: "抜きゲー",
  not_nukige: "非抜きゲー",
  like: "お気に入り",
  exist_path: "パスが存在",
} as const;

export type AttributeKey = (typeof ATTRIBUTES)[keyof typeof ATTRIBUTES];
export type Attribute = { key: AttributeKey; enabled: boolean };

export const PLAY_STATUS_KEYS: AttributeKey[] = [
  ATTRIBUTES.UNPLAYED,
  ATTRIBUTES.PLAYING,
  ATTRIBUTES.CLEARED,
  ATTRIBUTES.INTERRUPTED,
];
const NUKIGE_KEYS: AttributeKey[] = [ATTRIBUTES.NUKIGE, ATTRIBUTES.NOT_NUKIGE];

const EXPECTED_KEYS = Object.values(ATTRIBUTES);
const INITIAL_ATTRIBUTES: Attribute[] = EXPECTED_KEYS.map((v) => ({
  key: v,
  enabled: false,
}));

const createInitialAttributes = () => INITIAL_ATTRIBUTES.slice();

const isSearchAttribute = (value: unknown): value is Attribute => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<Attribute>;
  return (
    EXPECTED_KEYS.includes(candidate.key as AttributeKey) &&
    typeof candidate.enabled === "boolean"
  );
};

export const normalizeSearchAttributes = (value: unknown): Attribute[] => {
  if (!Array.isArray(value) || value.length !== EXPECTED_KEYS.length || !value.every(isSearchAttribute)) {
    return createInitialAttributes();
  }

  const storedMap = new Map<AttributeKey, boolean>(
    value.map((attribute) => [attribute.key, attribute.enabled]),
  );
  if (storedMap.size !== EXPECTED_KEYS.length) {
    return createInitialAttributes();
  }

  return EXPECTED_KEYS.map((key) => ({
    key,
    enabled: storedMap.get(key) ?? false,
  }));
};

export const searchAttributes = () => {
  const initialOrStoredAttributes = normalizeSearchAttributes(
    readLocalStorageJson("search-attributes", INITIAL_ATTRIBUTES),
  );
  const [attributes, getAttributes] = createWritable(initialOrStoredAttributes);
  attributes.subscribe(value => writeLocalStorageJson("search-attributes", value));

  const toggleEnable = (key: AttributeKey) => {
    const exclusive = [PLAY_STATUS_KEYS, NUKIGE_KEYS].find(group => group.includes(key));
    attributes.update(current => {
      const enabled = !current.find(attr => attr.key === key)?.enabled;
      return current.map(attr => {
        if (attr.key === key) return { ...attr, enabled };
        if (exclusive?.includes(attr.key)) return { ...attr, enabled: false };
        return attr;
      });
    });
  };

  return {
    attributes: {
      subscribe: attributes.subscribe,
    },
    toggleEnable,
    clear: (keepFavorite = false) => {
      const current = getAttributes();
      if (!current.some(attr => attr.enabled && (!keepFavorite || attr.key !== "like"))) return;
      attributes.set(keepFavorite
        ? current.map(attr => attr.key === "like" ? attr : { ...attr, enabled: false })
        : createInitialAttributes());
    },
  };
};

export const matchesAttribute = (
  element: CollectionElement,
  key: AttributeKey,
): boolean => {
  switch (key) {
    case "nukige":
      return element.isNukige;
    case "not_nukige":
      return !element.isNukige;
    case "exist_path":
      return !!element.installAt;
    case "like":
      return !!element.likeAt;
    case "unplayed":
      return element.playStatus === PlayStatus.Unplayed;
    case "playing":
      return element.playStatus === PlayStatus.Playing;
    case "cleared":
      return element.playStatus === PlayStatus.Cleared;
    case "interrupted":
      return (
        element.playStatus === PlayStatus.Interrupted ||
        element.playStatus === PlayStatus.LegacyShelved
      );
  }
};

export const FILTER_BY_ATTRIBUTE: {
  [key in AttributeKey]: (src: CollectionElement[]) => CollectionElement[];
} = {
  nukige: (src) => src.filter((v) => matchesAttribute(v, "nukige")),
  not_nukige: (src) => src.filter((v) => matchesAttribute(v, "not_nukige")),
  exist_path: (src) => src.filter((v) => matchesAttribute(v, "exist_path")),
  like: (src) => src.filter((v) => matchesAttribute(v, "like")),
  unplayed: (src) => src.filter((v) => matchesAttribute(v, "unplayed")),
  playing: (src) => src.filter((v) => matchesAttribute(v, "playing")),
  cleared: (src) => src.filter((v) => matchesAttribute(v, "cleared")),
  interrupted: (src) => src.filter((v) => matchesAttribute(v, "interrupted")),
};
