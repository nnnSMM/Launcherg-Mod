import { type SortOrder, sort } from "@/components/Sidebar/sort";
import type { CollectionElement, CollectionElementsWithLabel } from "@/lib/types";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
import type { Option } from "@/lib/filter";
import {
  FILTER_BY_ATTRIBUTE,
  type Attribute,
} from "@/components/Sidebar/searchAttributes";

export const search = (
  filteredOption: Option<number>[] | null,
  attributes: Attribute[],
  order: SortOrder,
  elements: CollectionElement[] = sidebarCollectionElements.value(),
): CollectionElementsWithLabel[] => {
  const fullList = filteredOption?.length === elements.length &&
    filteredOption.every((option, index) => option.value === elements[index].id);
  const matches = filteredOption && !fullList && new Set(filteredOption.map(option => option.value));
  const filteredElements = matches ? elements.filter(element => matches.has(element.id)) : elements;

  const filtered = attributes.reduce(
    (acc, cur) => (cur.enabled ? FILTER_BY_ATTRIBUTE[cur.key](acc) : acc),
    filteredElements
  );

  return sort(filtered, order);
};
