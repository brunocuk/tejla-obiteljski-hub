import { describe, expect, it } from "vitest";
import { isTransientBackendError } from "./transient-backend-error";

describe("isTransientBackendError", () => {
  it("prepoznaje PGRST303 razmak satova (Matejin slučaj 21.12.)", () => {
    expect(isTransientBackendError("JWT issued at future")).toBe(true);
  });

  it("prepoznaje istekli i nevažeći token", () => {
    expect(isTransientBackendError("JWT expired")).toBe(true);
    expect(isTransientBackendError("invalid token")).toBe(true);
    expect(isTransientBackendError("PGRST301")).toBe(true);
  });

  it("prepoznaje mrežni ispad", () => {
    expect(isTransientBackendError("TypeError: Failed to fetch")).toBe(true);
    expect(isTransientBackendError("fetch failed")).toBe(true);
  });

  it("stvarne poslovne greške propušta netaknute", () => {
    expect(isTransientBackendError("Naziv obitelji i ime su obavezni.")).toBe(false);
    expect(isTransientBackendError("Niste prijavljeni.")).toBe(false);
    expect(isTransientBackendError("")).toBe(false);
  });
});
