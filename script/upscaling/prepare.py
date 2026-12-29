"""Build a private luminance patch set. Never include the cache in a release."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image


def read_image(item):
    index, path, rgb = item
    with Image.open(path) as image:
        if min(image.size) < 600 or max(image.size) < 1000:
            return None
        if "A" in image.getbands() and image.getextrema()[-1][0] != 255:
            return None
        y = image.convert("L")
        preview = np.asarray(y.resize((32, 18), Image.Resampling.BOX), dtype=np.float32)
        # Use the same grid across frames to catch repeated backgrounds and UI.
        w, h = y.width // 80, y.height // 80
        tiles = np.asarray(y)[:80*h, :80*w].reshape(h, 80, w, 80).transpose(0, 2, 1, 3)
        tiles = tiles.reshape(-1, 80, 80)
        edges = np.abs(np.diff(tiles[:, ::4].astype(np.int16), axis=2)).mean((1, 2))
        # Keep both delicate gradients and high frequency detail, skipping solid fills.
        order = np.random.default_rng(index).permutation(np.flatnonzero(edges > 0.75))
        patches = tiles[order[:64]]
        small = patches.reshape(-1, 8, 10, 8, 10).mean((2, 4))
        signature = np.packbits(small > small.mean((1, 2), keepdims=True), axis=2)
        if rgb:
            color = np.asarray(image.convert("RGB"))[:80*h, :80*w]
            patches = color.reshape(h, 80, w, 80, 3).transpose(0, 2, 1, 3, 4).reshape(-1, 80, 80, 3)[order[:64]]
        return preview, patches, signature


def prepare(memos, extra, output, rgb):
    games = sorted((sorted(p.rglob("*.png")) for p in sorted(memos.iterdir()) if p.is_dir()),
                   key=len, reverse=True)
    if len(games) < 6 or not games[5]:
        raise ValueError("At least six game folders are needed for a title-disjoint split")
    # Hold out two complete titles before considering any other screenshots.
    groups = [("test", games[4]), ("validation", games[5])]
    groups += [("memos", files) for i, files in enumerate(games) if i not in (4, 5)]
    groups += [("extra", sorted(extra.rglob("*.png")))]
    previews = np.empty((sum(len(files) for _, files in groups), 18, 32), np.float32)
    seen, count, index = set(), 0, 0
    retained, pairs = [], []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for group_id, (name, files) in enumerate(groups):
            kept, patches, small = 0, [], 0
            for start in range(0, len(files), 48):
                batch = files[start:start+48]
                items = [(i, path, rgb) for i, path in enumerate(batch, index)]
                for path, result in zip(batch, pool.map(read_image, items)):
                    if result is None:
                        small += 1
                        continue
                    preview, tiles, signatures = result
                    # A dialogue change alone does not make a new scene. Compare the
                    # upper two thirds separately, across both sources and all splits.
                    delta = previews[:count] - preview
                    np.square(delta, out=delta)
                    full = delta.mean((1, 2))
                    similar = (full < 6**2) | ((delta[:, :12].mean((1, 2)) < 4**2) & (full < 25**2))
                    if similar.any():
                        if rgb and name == "validation" and len(pairs) < 32:
                            near = int(full.argmin())
                            other = retained[near]
                            if full[near] > 3**2 and other.parent == path.parent:
                                # Similarity is symmetric. Do not infer time order from filenames.
                                with Image.open(other) as a, Image.open(path) as b:
                                    if a.size == b.size:
                                        pairs.append(np.stack([np.asarray(i.convert("RGB").resize((640, 360), Image.Resampling.BICUBIC)) for i in (a, b)]))
                        continue
                    retained.append(path)
                    previews[count] = preview
                    count += 1
                    kept += 1
                    added = 0
                    for tile, signature in zip(tiles, signatures):
                        fingerprint = signature.tobytes()
                        if fingerprint in seen:
                            continue
                        seen.add(fingerprint)
                        patches.append(tile.copy())
                        added += 1
                        if added == 32:
                            break
                index += len(batch)
            print(name, group_id, f"input={len(files)} filtered={small} scenes={kept} patches={len(patches)}",
                  flush=True)
            if patches:
                np.save(output / f"{name}-{group_id}.npy", np.stack(patches), allow_pickle=False)
    if pairs:
        np.save(output / "pairs.npy", np.stack(pairs), allow_pickle=False)
        print(f"validation pairs={len(pairs)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("memos", type=Path)
    parser.add_argument("extra", type=Path, help="Only the clean originals, not the parent dataset")
    parser.add_argument("output", type=Path)
    parser.add_argument("--rgb", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    prepare(args.memos, args.extra, args.output, args.rgb)
