import { replaceCollectionElementRegistration } from "@/lib/replaceCollectionElementRegistration";
import type { CollectionElementRegistration } from "@/lib/replaceCollectionElementRegistration";

export const completeCollectionElementReplacement = async ({
  currentId,
  replacement,
  currentTabId,
  refetch,
  closeTab,
}: {
  currentId: number;
  replacement: CollectionElementRegistration;
  currentTabId: number | undefined;
  refetch: () => Promise<unknown>;
  closeTab: (tabId: number) => void;
}) => {
  await replaceCollectionElementRegistration(currentId, replacement);

  let refreshError: unknown;
  try {
    await refetch();
  } catch (error) {
    refreshError = error;
  }

  if (currentId !== replacement.gameCache.id && currentTabId !== undefined) {
    closeTab(currentTabId);
  }

  return { refreshError };
};
