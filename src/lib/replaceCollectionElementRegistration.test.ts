import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  deleteElement: vi.fn(),
  registerDetails: vi.fn(),
}));

vi.mock("@/lib/command", () => ({
  commandDeleteCollectionElement: mocks.deleteElement,
  commandUpsertCollectionElement: mocks.upsert,
}));

vi.mock("@/lib/registerCollectionElementDetails", () => ({
  registerCollectionElementDetails: mocks.registerDetails,
}));

import { replaceCollectionElementRegistration } from "./replaceCollectionElementRegistration";

const replacement = {
  exePath: "C:\\games\\new.exe",
  lnkPath: null,
  gameCache: {
    id: 2,
    gamename: "new game",
    thumbnailUrl: "https://example.invalid/new.png",
  },
};

describe("replaceCollectionElementRegistration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the old registration until the replacement and its details are saved", async () => {
    let resolveUpsert = () => {};
    let resolveDetails = () => {};
    mocks.upsert.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveUpsert = resolve;
        }),
    );
    mocks.registerDetails.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDetails = resolve;
        }),
    );
    mocks.deleteElement.mockResolvedValue(undefined);

    const operation = replaceCollectionElementRegistration(1, replacement);
    await vi.waitFor(() => expect(mocks.upsert).toHaveBeenCalledWith(replacement));
    expect(mocks.deleteElement).not.toHaveBeenCalled();

    resolveUpsert();
    await vi.waitFor(() => expect(mocks.registerDetails).toHaveBeenCalledOnce());
    expect(mocks.deleteElement).not.toHaveBeenCalled();

    resolveDetails();
    await operation;
    expect(mocks.deleteElement).toHaveBeenCalledWith(1);
  });

  it("does not delete the old registration when replacement setup fails", async () => {
    const error = new Error("thumbnail write failed");
    mocks.upsert.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.registerDetails).not.toHaveBeenCalled();
    expect(mocks.deleteElement).not.toHaveBeenCalled();
  });

  it("keeps the old registration when replacement details fail", async () => {
    const error = new Error("detail database failure");
    mocks.upsert.mockResolvedValue(undefined);
    mocks.registerDetails.mockRejectedValue(error);

    await expect(replaceCollectionElementRegistration(1, replacement)).rejects.toBe(error);

    expect(mocks.deleteElement).not.toHaveBeenCalled();
  });

  it("does not delete anything when only the path for the same game changes", async () => {
    mocks.upsert.mockResolvedValue(undefined);
    mocks.registerDetails.mockResolvedValue(undefined);

    await replaceCollectionElementRegistration(2, replacement);

    expect(mocks.deleteElement).not.toHaveBeenCalled();
  });
});
