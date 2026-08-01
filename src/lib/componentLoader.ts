export const COMPONENT_LOAD_DEADLINE_MS = 15_000;

export class ComponentLoadTimeoutError extends Error {
  constructor(scope: string, deadlineMs: number) {
    super(`Timed out loading ${scope} after ${deadlineMs}ms`);
    this.name = "ComponentLoadTimeoutError";
  }
}

export const loadComponentWithDeadline = <T>(
  loader: () => Promise<T>,
  scope: string,
  deadlineMs = COMPONENT_LOAD_DEADLINE_MS,
) =>
  new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new ComponentLoadTimeoutError(scope, deadlineMs));
    }, deadlineMs);

    let loadPromise: Promise<T>;
    try {
      loadPromise = loader();
    } catch (error) {
      clearTimeout(timeoutId);
      reject(error);
      return;
    }

    loadPromise.then(
      (component) => {
        clearTimeout(timeoutId);
        resolve(component);
      },
      (error) => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
