/**
 * Temporary, LOCAL screenshot database only: an owner login, appointments,
 * a submitted proof and reviews for the spa, so both sides can be captured.
 */
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { getActivity } from "@/lib/platform/activities";

if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("not local");

const SLUG = "zen-spa-cotonou";
const EMAIL = "zen-spa@exemple.test";
const PASSWORD = "SpaDemo2026!";

/** Local Cotonou time (UTC+1) to an instant. */
const at = (dayOffset: number, h: number, m = 0) => {
  const d = new Date();
  const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + dayOffset, h - 1, m);
  return new Date(base);
};
const token = () => randomBytes(24).toString("base64url");
const ref = () => "RDV-" + randomBytes(3).toString("hex").toUpperCase().slice(0, 4) + "-" + randomBytes(3).toString("hex").toUpperCase().slice(0, 4);

const F = (n: string) => `/_shots/${n}.jpg`;
const PH = {
  stones: "0f6ecebccf83848234e4ccbb961a6c01", therapist: "8b53e47bfba8adca2d2e0853670615d3",
  back: "09aaa443d3be1f0939a4571887053055", roses: "75c72bc509291d0be81da1b9faca5607",
};

async function createSpa() {
  await prisma.provider.deleteMany({ where: { slug: SLUG } });
  const activity = getActivity("bien-etre");
  const provider = await prisma.provider.create({
    data: {
      slug: SLUG, status: "ACTIVE", plan: "BUSINESS", businessName: "Zen Spa", ownerName: "Fifamè Agossou",
      tagline: "Massages et rituels bien-être", coverImageUrl: F(PH.therapist),
      description: "Spa à Cotonou : massages relaxants, pierres chaudes et rituels.",
      email: EMAIL, phone: "+229 01 97 12 34 56", whatsappPhone: "+229 01 97 12 34 56",
      addressLine: "Haie Vive", city: "Cotonou", country: "Bénin", timezone: "Africa/Porto-Novo", locale: "fr", currency: "XOF",
    },
  });
  await prisma.theme.create({ data: { providerId: provider.id, ...activity.palette, buttonRadius: "full", layoutVariant: "classic" } });
  await prisma.siteSettings.create({
    data: {
      providerId: provider.id, heroEyebrow: "Spa et massages · Cotonou", heroHeadline: "Une heure pour vous, loin du bruit",
      heroSubheadline: "Massage relaxant, pierres chaudes ou rituel complet : choisissez votre moment et réservez en ligne.",
      heroCtaLabel: "Réserver mon massage", aboutTitle: "Prendre le temps de souffler",
      aboutQuote: "Ici, le téléphone reste à l'entrée. Le reste, on s'en occupe.", aboutPortraitUrl: F(PH.therapist), showRealisations: true,
    },
  });
  await prisma.bookingSettings.create({ data: { providerId: provider.id, bookingEnabled: true, minLeadTimeMinutes: 60 } });
  for (let d = 0; d < 7; d++) {
    await prisma.workingHours.create({ data: { providerId: provider.id, dayOfWeek: d, active: d !== 0, openMinute: 540, closeMinute: 1140 } });
  }
  await prisma.providerHighlight.createMany({
    data: [
      ["7 ans", "de massages", "Praticienne certifiée."], [null, "Huiles naturelles", "Karité et huiles locales."], [null, "Cabine au calme", "Musique douce, lumière tamisée."],
    ].map(([meta, title, description], i) => ({ providerId: provider.id, kind: "COMMITMENT" as const, meta, title: title as string, description: description as string, position: i })),
  });
  const massages = await prisma.category.create({ data: { providerId: provider.id, name: "Massages", position: 0 } });
  const rituels = await prisma.category.create({ data: { providerId: provider.id, name: "Rituels", position: 1 } });
  const defs: Array<[string, string, string, number, number, number, string, string]> = [
    ["Massage relaxant", "massage-relaxant", "Corps entier, pression douce.", 60, 15000, 5000, PH.back, massages.id],
    ["Pierres chaudes", "pierres-chaudes", "La chaleur qui dénoue les tensions.", 75, 20000, 5000, PH.stones, massages.id],
    ["Massage du dos", "massage-du-dos", "Ciblé, quand le temps manque.", 30, 9000, 0, PH.therapist, massages.id],
    ["Réflexologie plantaire", "reflexologie-plantaire", "Massage des pieds, détente profonde.", 45, 12000, 3000, PH.roses, rituels.id],
  ];
  const ids: string[] = [];
  for (const [i, [name, slug, short, minutes, price, deposit, img, cat]] of defs.entries()) {
    const s = await prisma.service.create({
      data: {
        providerId: provider.id, name, slug, categoryId: cat, shortDescription: short, description: short, imageUrl: F(img), popular: i === 0,
        price, durationMinutes: minutes, bufferAfterMinutes: 15, depositRequired: deposit > 0, depositType: deposit > 0 ? "FIXED" : "NONE", depositValue: deposit, position: i,
      },
    });
    ids.push(s.id);
  }
  await prisma.galleryImage.createMany({
    data: [PH.therapist, PH.stones, PH.back, PH.roses].map((n, i) => ({ providerId: provider.id, url: F(n), featured: true, position: i, serviceId: ids[i] })),
  });
  await prisma.paymentInstruction.create({ data: { providerId: provider.id, paymentMethod: "MTN MoMo", accountNumber: "01 97 12 34 56", accountName: "Fifamè Agossou" } });
  await prisma.faqItem.createMany({
    data: [
      { providerId: provider.id, question: "Comment réserver ?", answer: "Choisissez votre massage, puis votre créneau, et envoyez l'acompte par Mobile Money.", position: 0 },
      { providerId: provider.id, question: "Puis-je changer mon horaire ?", answer: "Oui, depuis le lien reçu par e-mail, jusqu'à 24 h avant le rendez-vous.", position: 1 },
    ],
  });
  return provider;
}

async function main() {
  const provider = await createSpa();
  await prisma.user.deleteMany({ where: { email: EMAIL } });
  await prisma.user.create({
    data: { providerId: provider.id, email: EMAIL, name: provider.ownerName, role: "PROVIDER", passwordHash: await bcrypt.hash(PASSWORD, 10) },
  });

  const services = await prisma.service.findMany({ where: { providerId: provider.id }, orderBy: { position: "asc" } });
  const S = { relax: services[0], stones: services[1], back: services[2], feet: services[3] };

  type Row = { day: number; h: number; m?: number; svc: typeof services[number]; name: string; phone: string; status: "CONFIRMED" | "PAYMENT_PROOF_SUBMITTED" | "AWAITING_PAYMENT" | "COMPLETED"; proof?: boolean; review?: [number, string] };
  const rows: Row[] = [
    // today
    { day: 0, h: 9, svc: S.relax, name: "Grâce Hounkpè", phone: "+229 01 97 45 12 30", status: "CONFIRMED" },
    { day: 0, h: 11, svc: S.stones, name: "Prisca Dossou", phone: "+229 01 96 22 41 07", status: "PAYMENT_PROOF_SUBMITTED", proof: true },
    { day: 0, h: 14, m: 30, svc: S.back, name: "Murielle Agbo", phone: "+229 01 95 87 03 64", status: "CONFIRMED" },
    { day: 0, h: 16, svc: S.feet, name: "Estelle Gbaguidi", phone: "+229 01 94 10 55 82", status: "CONFIRMED" },
    // tomorrow
    { day: 1, h: 9, m: 30, svc: S.feet, name: "Larissa Tossou", phone: "+229 01 97 61 28 49", status: "AWAITING_PAYMENT" },
    { day: 1, h: 11, svc: S.relax, name: "Carine Sossa", phone: "+229 01 96 74 90 15", status: "CONFIRMED" },
    { day: 1, h: 15, svc: S.stones, name: "Fifamè Adjovi", phone: "+229 01 98 33 16 72", status: "CONFIRMED" },
    // later this week
    { day: 2, h: 10, svc: S.relax, name: "Nadège Lokossou", phone: "+229 01 95 48 27 36", status: "CONFIRMED" },
    { day: 2, h: 13, svc: S.back, name: "Ruth Mensah", phone: "+229 01 97 02 66 91", status: "CONFIRMED" },
    { day: 3, h: 10, svc: S.stones, name: "Inès Kpossou", phone: "+229 01 96 57 81 24", status: "CONFIRMED" },
    { day: 4, h: 11, svc: S.relax, name: "Sandrine Akpovi", phone: "+229 01 94 39 72 58", status: "CONFIRMED" },
  ];
  // the last three weeks, done
  const past = ["Josiane Padonou", "Aïcha Bello", "Mireille Zinsou", "Ornella Houngbo", "Patricia Agossa", "Sènan Kiki", "Rachelle Dah", "Edwige Tchibozo", "Bernice Ahouandjinou", "Flora Gnanvi", "Armelle Sagbo", "Yasmine Alladayè", "Prudence Hessou", "Charlotte Vodounon", "Hortense Avocè", "Gisèle Akakpo"];
  const reviews: Array<[number, string]> = [
    [5, "Une vraie parenthèse. Je suis repartie toute légère, je reviens le mois prochain."],
    [5, "Les pierres chaudes, c'est magique pour le dos. Accueil très doux."],
    [4, "Très bon massage, cabine calme. Réservation en ligne super simple."],
    [5, "Réservé le soir depuis mon téléphone, tout était prêt à mon arrivée."],
  ];
  past.forEach((name, i) => {
    rows.push({ day: -(1 + Math.floor(i * 1.3)), h: 9 + (i % 4) * 2, svc: [S.relax, S.stones, S.back, S.feet][i % 4], name, phone: "+229 01 9" + (i % 9) + " 00 00 0" + (i % 10), status: "COMPLETED", review: reviews[i] });
  });

  let proofApptId = "";
  let clientToken = "";
  for (const r of rows) {
    const startsAt = at(r.day, r.h, r.m ?? 0);
    const serviceEndsAt = new Date(startsAt.getTime() + r.svc.durationMinutes * 60_000);
    const endsAt = new Date(serviceEndsAt.getTime() + r.svc.bufferAfterMinutes * 60_000);
    const deposit = r.svc.depositRequired ? r.svc.depositValue : 0;
    const paid = r.status === "CONFIRMED" || r.status === "COMPLETED";
    const a = await prisma.appointment.create({
      data: {
        reference: ref(), accessToken: token(), providerId: provider.id, serviceId: r.svc.id,
        customerName: r.name, customerPhone: r.phone, customerEmail: "cliente@exemple.test",
        startsAt, serviceEndsAt, endsAt, status: r.status,
        validationMethod: deposit > 0 ? "MANUAL_PAYMENT" : "NO_DEPOSIT",
        currency: "XOF", totalAmount: r.svc.price, depositAmount: deposit, balanceAmount: r.svc.price - deposit,
        paymentStatus: deposit === 0 ? "NOT_REQUIRED" : paid ? "VERIFIED" : r.status === "PAYMENT_PROOF_SUBMITTED" ? "PROOF_SUBMITTED" : "PENDING",
        paymentVerifiedAt: deposit > 0 && paid ? new Date(startsAt.getTime() - 86_400_000) : null,
        paymentSubmittedAt: r.status === "PAYMENT_PROOF_SUBMITTED" ? new Date(Date.now() - 20 * 60_000) : null,
        expiresAt: r.status === "AWAITING_PAYMENT" ? new Date(Date.now() + 25 * 60_000) : r.status === "PAYMENT_PROOF_SUBMITTED" ? new Date(Date.now() + 100 * 60_000) : null,
        createdAt: new Date(startsAt.getTime() - 3 * 86_400_000),
      },
    });
    if (r.proof) {
      proofApptId = a.id;
      await prisma.paymentProof.create({
        data: { appointmentId: a.id, storageKey: "proofs/spa-exemple.png", originalName: "capture-momo.png", mimeType: "image/png", sizeBytes: 40000, status: "SUBMITTED", submittedAt: new Date(Date.now() - 20 * 60_000) },
      });
    }
    if (r.review) {
      await prisma.review.create({ data: { providerId: provider.id, appointmentId: a.id, serviceId: r.svc.id, customerName: r.name.split(" ")[0] + " " + r.name.split(" ")[1][0] + ".", rating: r.review[0], comment: r.review[1] } });
    }
    if (r.day === 4) clientToken = a.accessToken;
  }
  console.log(JSON.stringify({ email: EMAIL, password: PASSWORD, proofApptId, clientToken }));
}
main().finally(() => prisma.$disconnect());
