const changeSelection = (change: (ids: Set<number>, id: number) => void) =>
  (displayedItems: { id: number }[], currentSelection: Set<number>) => {
    const next = new Set(currentSelection);
    for (const { id } of displayedItems) change(next, id);
    return next;
  };

export const selectAll = changeSelection((ids, id) => ids.add(id));
export const deselectAll = changeSelection((ids, id) => ids.delete(id));
export const toggleAll = changeSelection((ids, id) => {
  if (!ids.delete(id)) ids.add(id);
});
