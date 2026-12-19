import { convertFileSrc } from "@tauri-apps/api/core";
import { commandRepairScreenshotThumbnail } from "@/lib/command";
import type { Screenshot } from "@/lib/types";

// Missing previews are rare after capture/import. Limit repairs for older libraries
// and drop queued work when a virtual row scrolls away.
const pending = new Set<() => Promise<void>>();
let active = 0;

function pump() {
  while (active < 2 && pending.size) {
    const [repair] = pending;
    pending.delete(repair);
    active++;
    void repair().finally(() => {
      active--;
      pump();
    });
  }
}

export function screenshotPreview(node: HTMLImageElement, initial: Screenshot) {
  let current: Screenshot | undefined;
  let stage: "preview" | "repairing" | "retry" | "original";

  const showOriginal = (shot: Screenshot) => {
    stage = "original";
    node.src = convertFileSrc(shot.filename);
  };

  const repair = async () => {
    const shot = current;
    if (!shot) return;
    const path = await commandRepairScreenshotThumbnail(shot.gameId, shot.id).catch(() => null);
    if (current !== shot) return;
    if (!path) return showOriginal(shot);
    stage = "retry";
    node.src = convertFileSrc(path) + "?repaired=1";
  };

  const handleError = () => {
    if (!current) return;
    if (stage === "preview") {
      stage = "repairing";
      pending.add(repair);
      pump();
    } else if (stage === "retry") {
      showOriginal(current);
    }
  };

  function update(shot: Screenshot) {
    if (current?.id === shot.id && current.filename === shot.filename &&
        current.thumbnailFilename === shot.thumbnailFilename && current.gameId === shot.gameId) return;
    pending.delete(repair);
    current = shot;
    if (!shot.thumbnailFilename) return showOriginal(shot);
    stage = "preview";
    node.src = convertFileSrc(shot.thumbnailFilename);
  }

  node.addEventListener("error", handleError);
  update(initial);
  return {
    update,
    destroy() {
      current = undefined;
      pending.delete(repair);
      node.removeEventListener("error", handleError);
    },
  };
}
