import { fc, it } from "@fast-check/vitest";
import { describe, expect } from "vitest";
import { z } from "zod";

import { createSafeStorage } from "@/src/shared/storage";
import { instrumentArb } from "@/tests/property/arbitraries";

const persistedInstrumentSchema = z.object({
  symbol: z.string().min(1),
  name: z.string().min(1),
});

function createThrowingStorage(): Storage {
  return {
    getItem: () => {
      throw new DOMException("Storage unavailable", "SecurityError");
    },
    setItem: () => {
      throw new DOMException("Storage quota exceeded", "QuotaExceededError");
    },
    removeItem: () => {
      throw new DOMException("Storage unavailable", "SecurityError");
    },
    clear: () => {
      throw new DOMException("Storage unavailable", "SecurityError");
    },
    key: () => null,
    length: 0,
  };
}

describe("shared-storage (property-based)", () => {
  it.prop([fc.string({ minLength: 1, maxLength: 32 }), fc.string({ maxLength: 128 })])(
    "round-trips arbitrary strings consistently in SSR and throwing-storage fallback modes",
    (key, value) => {
      const ssrStorage = createSafeStorage(null);
      const fallbackStorage = createSafeStorage(createThrowingStorage());

      for (const storage of [ssrStorage, fallbackStorage]) {
        expect(storage.setItem(key, value)).toBe(true);
        expect(storage.getItem(key)).toBe(value);
        expect(storage.removeItem(key)).toBe(true);
        expect(storage.getItem(key)).toBeNull();
      }
    },
  );

  it.prop([fc.string({ minLength: 1, maxLength: 32 }), instrumentArb])(
    "round-trips schema-validated JSON payloads without data loss",
    (key, instrument) => {
      const storage = createSafeStorage(null);

      expect(storage.setJSON(key, instrument)).toBe(true);
      expect(storage.getJSON(key, persistedInstrumentSchema)).toEqual(instrument);
    },
  );

  it.prop([fc.string({ minLength: 1, maxLength: 32 }), fc.string({ maxLength: 200 })])(
    "never throws on arbitrary raw strings and always yields a valid object or fallback",
    (key, arbitraryPayload) => {
      const storage = createSafeStorage(null);
      const fallback = { symbol: "ES", name: "E-mini S&P 500" };

      storage.setItem(key, arbitraryPayload);

      const result = storage.getJSON(key, persistedInstrumentSchema, fallback);

      expect(persistedInstrumentSchema.safeParse(result).success).toBe(true);
    },
  );
});
