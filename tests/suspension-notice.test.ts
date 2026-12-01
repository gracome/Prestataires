import { describe, expect, it } from "vitest";
import { suspensionNoticeEmail } from "@/lib/plans/subscription";

/**
 * The letter that goes with a suspension: why her site is gone, that nothing
 * is lost, and how to bring it back.
 */
describe("suspensionNoticeEmail", () => {
  const base = {
    businessName: "Fanny Beauty & Hair",
    ownerName: "Fanny",
    currency: "XOF",
    plan: "BUSINESS" as const,
    endedAt: new Date("2026-11-30T23:00:00Z"),
  };

  it("names the trial that ended, and leads to payment", () => {
    const letter = suspensionNoticeEmail({ ...base, lapsed: true, trial: true });
    expect(letter.subject).toBe("Votre compte est suspendu");
    expect(letter.text).toContain("essai gratuit");
    expect(letter.text).toContain("30 novembre 2026");
    expect(letter.html).toContain("/dashboard/abonnement");
    for (const name of ["Essentiel", "Rendez-vous", "Business"]) expect(letter.text).toContain(name);
  });

  it("speaks of the subscription once she has paid before", () => {
    const letter = suspensionNoticeEmail({ ...base, lapsed: true, trial: false });
    expect(letter.text).toContain("abonnement Business a pris fin");
  });

  it("does not ask for money when the period is still paid", () => {
    const letter = suspensionNoticeEmail({ ...base, lapsed: false, trial: false });
    expect(letter.html).not.toContain("/dashboard/abonnement");
    expect(letter.text).toContain("WhatsApp");
  });

  it("never uses a long dash", () => {
    for (const lapsed of [true, false]) {
      const letter = suspensionNoticeEmail({ ...base, lapsed, trial: true });
      expect(letter.text).not.toMatch(/[—–]/);
      expect(letter.html).not.toMatch(/[—–]/);
    }
  });
});
