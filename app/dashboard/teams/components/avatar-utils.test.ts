import { describe, expect, it } from "vitest";
import { AVATAR_TONES, avatarTone, personInitials } from "./avatar-utils";

describe("personInitials", () => {
  it("uses first and last word, or the email's local part", () => {
    expect(personInitials("Priya Raman")).toBe("PR");
    expect(personInitials("Mary Jane Watson")).toBe("MW");
    expect(personInitials("ops@acme.test")).toBe("OP");
    expect(personInitials("jane.doe@acme.test")).toBe("JD");
    expect(personInitials("   ")).toBe("?");
  });
});

describe("avatarTone", () => {
  it("is stable for a name and always a known tone", () => {
    expect(avatarTone("Priya Raman")).toBe(avatarTone("Priya Raman"));
    for (const n of ["A", "Marcus Chen", "x@y.z", ""]) expect(AVATAR_TONES).toContain(avatarTone(n));
  });
});
