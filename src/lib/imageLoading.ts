import {
  EXTERNAL_REQUEST_TIMEOUT_MS,
  withRequestTimeout,
} from "@/lib/requestTimeout";

export const loadImageWithTimeout = (
  src: string,
  timeoutMs = EXTERNAL_REQUEST_TIMEOUT_MS,
) =>
  withRequestTimeout(
    (signal) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        const cleanup = () => {
          image.onload = null;
          image.onerror = null;
          signal.removeEventListener("abort", handleAbort);
        };
        const handleAbort = () => {
          cleanup();
          reject(
            signal.reason ??
              new DOMException("Image loading aborted", "AbortError"),
          );
        };

        image.onload = () => {
          cleanup();
          resolve(image);
        };
        image.onerror = () => {
          cleanup();
          reject(new Error("Image loading failed"));
        };
        signal.addEventListener("abort", handleAbort, { once: true });
        image.src = src;
      }),
    timeoutMs,
  );
