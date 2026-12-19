import { localStorageWritable } from "@/lib/utils";
import { query } from "@/store/query";
import type { SortOrder } from "@/components/Sidebar/sort";
import type { Attribute } from "@/components/Sidebar/searchAttributes";
import { searchAttributes as createSearchAttributesStore } from "@/components/Sidebar/searchAttributes";

export const currentSortOrder = localStorageWritable<SortOrder>("sort-order", "gamename-asc");

const { attributes: globalAttributesStore, toggleEnable: globalToggleAttributeEnable, clear: clearAttributes } = createSearchAttributesStore();
export const currentAttributes = globalAttributesStore;
export const toggleAttribute = globalToggleAttributeEnable;
export const resetLibraryOptions = () => clearAttributes(true);

export function clearLibraryFilters() {
  query.set("");
  clearAttributes();
}
