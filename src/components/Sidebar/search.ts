import { type SortOrder, sort } from "@/components/Sidebar/sort";
import type { CollectionElement, CollectionElementsWithLabel } from "@/lib/types";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import type { Option } from "@/lib/filter";
import { matchesAttribute, type Attribute } from "@/components/Sidebar/searchAttributes";

// A library refresh publishes a new array. Only title order is independent of
// the group membership and first matching item (notably the brand reading).
const titleOrder = new WeakMap<CollectionElement[], {
  order: SortOrder;
  games: CollectionElement[];
}>();

export const search = (
  filteredOption: Option<number>[] | null,
  attributes: Attribute[],
  order: SortOrder,
  elements: CollectionElement[] = sidebarCollectionElements.value(),
): CollectionElementsWithLabel[] => {
  const fullList = filteredOption?.length === elements.length &&
    filteredOption.every((option, index) => option.value === elements[index].id);
  const matches = filteredOption && !fullList && new Set(filteredOption.map(option => option.value));
  const enabled = attributes.filter(attr => attr.enabled);
  const include = (game: CollectionElement) =>
    (!matches || matches.has(game.id)) && enabled.every(attr => matchesAttribute(game, attr.key));
  const filtering = !!matches || enabled.length > 0;
  if (order === "gamename-asc" || order === "gamename-desc") {
    const cached = titleOrder.get(elements);
    if (cached?.order === order) {
      return [{ label: "すべて", elements: filtering ? cached.games.filter(include) : cached.games.slice() }];
    }
    // Do not sort the entire library just to display a small initial subset.
    if (!filtering) {
      const groups = sort(elements, order);
      titleOrder.set(elements, { order, games: groups[0].elements.slice() });
      return groups;
    }
  }
  return sort(filtering ? elements.filter(include) : elements, order);
};
