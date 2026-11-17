import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "./random-uuid.ts";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const originalCrypto = globalThis.crypto;

afterEach(() => {
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: originalCrypto });
  vi.restoreAllMocks();
});

function setCrypto(value: Crypto | undefined): void {
  Object.defineProperty(globalThis, "crypto", { configurable: true, value });
}

describe("randomUUID", () => {
  it("uses crypto.randomUUID when it exists", () => {
    const native = vi.fn(() => "123e4567-e89b-42d3-a456-426614174000");
    setCrypto({ ...originalCrypto, randomUUID: native } as Crypto);
    expect(randomUUID()).toBe("123e4567-e89b-42d3-a456-426614174000");
    expect(native).toHaveBeenCalledOnce();
  });

  it("falls back to crypto.getRandomValues when randomUUID is missing", () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(0);
      return bytes;
    });
    setCrypto({ getRandomValues } as unknown as Crypto);
    expect(randomUUID()).toBe("00000000-0000-4000-8000-000000000000");
    expect(getRandomValues).toHaveBeenCalledOnce();
  });

  it("falls back to Math.random when Web Crypto is unavailable", () => {
    setCrypto(undefined);
    const ids = new Set(Array.from({ length: 8 }, () => randomUUID()));
    expect(ids.size).toBe(8);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  it("returns an RFC 4122 version-4 UUID in the default environment", () => {
    expect(randomUUID()).toMatch(UUID_V4);
  });
});
