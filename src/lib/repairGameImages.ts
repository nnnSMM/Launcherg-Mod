import { commandGetPendingGameImages, commandRepairGameImages } from "@/lib/command";
import { reportError } from "@/lib/errors";
import { scrapeAllGameCacheOnes } from "@/lib/scrapeAllGame";
import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";

const CATALOG_BATCH_SIZE = 500;
const REPAIR_CONCURRENCY = 2;

// Run after the main window paints. Keep capacity for user-initiated imports.
export async function repairGameImagesForStartup() {
  const pending = await commandGetPendingGameImages();
  const changed: number[] = [];
  let refresh: ReturnType<typeof setTimeout> | undefined;
  const refreshLibrary = () => {
    refresh = undefined;
    return sidebarCollectionElements.refetchImages(changed.splice(0))
      .catch((error) => reportError("startup.gameImages.refresh", error));
  };

  for (let start = 0; start < pending.length; start += CATALOG_BATCH_SIZE) {
    const batch = pending.slice(start, start + CATALOG_BATCH_SIZE);
    const ids = batch.filter((game) => game.thumbnail && game.id > 0).map((game) => game.id);
    const covers = ids.length
      ? scrapeAllGameCacheOnes(ids)
          .then((games) => new Map(games.map((game) => [game.id, game.thumbnailUrl])))
          .catch((error) => {
            reportError("startup.gameImages.catalog", error);
            return new Map<number, string>();
          })
      : undefined;

    // Icon-only repairs need no catalog query. A failed lookup still leaves the
    // native cache, installed Steam artwork and the registered launch target.
    batch.sort((a, b) => Number(a.thumbnail) - Number(b.thumbnail));
    let next = 0;
    const worker = async () => {
      while (next < batch.length) {
        const { id, thumbnail } = batch[next++];
        try {
          const url = thumbnail ? (await covers)?.get(id) : undefined;
          if (await commandRepairGameImages(id, url)) {
            changed.push(id);
            refresh ??= setTimeout(refreshLibrary, 1000);
          }
        } catch (error) {
          reportError("startup.gameImages.repair", error);
        }
      }
    };
    await Promise.all(Array.from({ length: REPAIR_CONCURRENCY }, worker));
  }
  if (refresh !== undefined) {
    clearTimeout(refresh);
    await refreshLibrary();
  }
}
