/** Temporary, LOCAL database only: a short procedure for each spa service. */
import { prisma } from "@/lib/db";

if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")) throw new Error("not local");

const STEPS: Record<string, Array<[string, string, number]>> = {
  "massage-relaxant": [["Accueil et échange", "On parle de vos tensions et de la pression que vous aimez.", 5], ["Massage du corps", "Mouvements lents et enveloppants, à l'huile de karité.", 50], ["Retour au calme", "Une infusion avant de repartir.", 5]],
  "pierres-chaudes": [["Préparation", "Les pierres chauffent pendant que vous vous installez.", 5], ["Massage aux pierres", "La chaleur pénètre les muscles du dos et des jambes.", 60], ["Repos", "Quelques minutes allongée, au calme.", 10]],
  "massage-du-dos": [["Échauffement", "Effleurages pour détendre la peau et les muscles.", 5], ["Travail du dos", "Pressions ciblées sur les épaules et le bas du dos.", 25]],
  "reflexologie-plantaire": [["Bain de pieds", "Eau tiède et pétales de rose.", 10], ["Réflexologie", "Pressions sur les points réflexes de la voûte plantaire.", 35]],
};

async function main() {
  const p = await prisma.provider.findUniqueOrThrow({ where: { slug: "zen-spa-cotonou" } });
  for (const [slug, steps] of Object.entries(STEPS)) {
    const s = await prisma.service.findFirstOrThrow({ where: { providerId: p.id, slug } });
    await prisma.serviceStep.deleteMany({ where: { serviceId: s.id } });
    await prisma.serviceStep.createMany({ data: steps.map(([title, description, durationMinutes], position) => ({ serviceId: s.id, title, description, durationMinutes, position })) });
  }
  console.log("ok");
}
main().finally(() => prisma.$disconnect());
