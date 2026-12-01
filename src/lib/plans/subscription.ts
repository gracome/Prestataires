import type { BillingPeriod, Plan, PlanFeature, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sendMail } from "@/lib/email/mailer";
import { renderEmail } from "@/lib/email/layout";
import { appUrl } from "@/lib/env";
import { CONTACT } from "@/lib/marketing/product";
import { formatMoney } from "@/lib/money";
import { monthsInPeriod, planLabel, PLAN_ORDER, PLANS, priceFor } from "./catalogue";

/**
 * The subscription lifecycle.
 *
 * Money is collected outside the application — mobile money, cash, transfer —
 * so nothing here charges anyone. What it does is keep the consequences of
 * payment and non-payment automatic: a period that is recorded extends access,
 * and a period that lapses withdraws it without anybody remembering to.
 */

/** How long before expiry the provider is warned. */
const NOTICE_DAYS = 7;

const DAY_MS = 86_400_000;

export function addMonths(from: Date, months: number): Date {
  const result = new Date(from);
  const targetMonth = result.getMonth() + months;
  result.setMonth(targetMonth);

  // 31 January plus one month is 3 March by default, which would quietly gift
  // two days every time. Clamp to the last day of the intended month instead.
  if (result.getMonth() !== ((targetMonth % 12) + 12) % 12) {
    result.setDate(0);
  }
  return result;
}

/**
 * Record a payment and extend the paid period.
 *
 * A renewal paid early extends from the current end date rather than from
 * today, so paying ahead never costs the days already bought. A renewal paid
 * late starts from today: an account that lapsed in March and pays in June is
 * not owed March to June.
 */
export async function recordSubscriptionPayment(input: {
  providerId: string;
  plan: Plan;
  billingPeriod: BillingPeriod;
  extraModules: PlanFeature[];
  amount?: number;
  method?: "CASH" | "MOBILE_MONEY" | "CARD" | "BANK_TRANSFER" | "OTHER";
  note?: string;
  recordedById?: string;
  now?: Date;
  client?: PrismaClient | Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
}): Promise<{ periodEndsAt: Date; amount: number }> {
  const db = input.client ?? prisma;
  const now = input.now ?? new Date();

  const provider = await db.provider.findUniqueOrThrow({
    where: { id: input.providerId },
    select: { currency: true, subscriptionEndsAt: true },
  });

  const startFrom =
    provider.subscriptionEndsAt && provider.subscriptionEndsAt > now
      ? provider.subscriptionEndsAt
      : now;

  const periodEndsAt = addMonths(startFrom, monthsInPeriod(input.billingPeriod));
  const amount =
    input.amount ??
    priceFor(input.plan, input.billingPeriod, input.extraModules);

  await db.subscriptionPayment.create({
    data: {
      providerId: input.providerId,
      amount,
      currency: provider.currency,
      plan: input.plan,
      billingPeriod: input.billingPeriod,
      periodEndsAt,
      method: input.method ?? "MOBILE_MONEY",
      note: input.note,
      recordedById: input.recordedById,
    },
  });

  await db.provider.update({
    where: { id: input.providerId },
    data: {
      plan: input.plan,
      billingPeriod: input.billingPeriod,
      extraModules: input.extraModules,
      subscriptionEndsAt: periodEndsAt,
      // A fresh period deserves a fresh warning later on.
      renewalNoticeSentAt: null,
      // Paying brings a suspended account back, but never promotes a draft:
      // an account still being set up stays a draft until someone publishes it.
      ...(await shouldReactivate(db, input.providerId) ? { status: "ACTIVE" as const } : {}),
    },
  });

  return { periodEndsAt, amount };
}

async function shouldReactivate(
  db: Pick<PrismaClient, "provider">,
  providerId: string,
): Promise<boolean> {
  const current = await db.provider.findUniqueOrThrow({
    where: { id: providerId },
    select: { status: true },
  });
  return current.status === "SUSPENDED";
}

/**
 * Suspend the accounts whose paid period has run out.
 *
 * Suspension is the existing lever: it already removes the provider from the
 * public site, the availability engine and every booking route. Sessions are
 * closed too, so an open tab stops being a way in.
 *
 * Providers with no end date are left alone. That is a trial, or an account
 * being set up, and chasing it for payment would be wrong.
 */
export async function suspendLapsedSubscriptions(
  now: Date,
  errors: string[] = [],
): Promise<number> {
  const lapsed = await prisma.provider.findMany({
    where: {
      status: "ACTIVE",
      subscriptionEndsAt: { not: null, lt: now },
    },
    select: { id: true },
    take: 200,
  });

  if (lapsed.length === 0) return 0;

  const ids = lapsed.map((provider) => provider.id);

  await prisma.$transaction([
    prisma.provider.updateMany({
      where: { id: { in: ids } },
      data: { status: "SUSPENDED" },
    }),
    prisma.session.deleteMany({ where: { user: { providerId: { in: ids } } } }),
  ]);

  // Each one is told why her site went dark, and how to bring it back.
  for (const id of ids) {
    const result = await sendSuspensionNotice(id, now);
    if (!result.ok) errors.push(`suspension notice: ${result.error}`);
  }

  return ids.length;
}

/**
 * Warn the providers whose period ends within the week.
 *
 * Sent once per period: renewalNoticeSentAt is cleared when a payment extends
 * the period, so the next warning belongs to the next period and this one is
 * not repeated every five minutes.
 */
export async function sendRenewalNotices(
  now: Date,
  errors: string[],
): Promise<number> {
  const horizon = new Date(now.getTime() + NOTICE_DAYS * DAY_MS);

  const due = await prisma.provider.findMany({
    where: {
      status: "ACTIVE",
      renewalNoticeSentAt: null,
      subscriptionEndsAt: { not: null, gte: now, lte: horizon },
    },
    select: {
      id: true,
      email: true,
      businessName: true,
      ownerName: true,
      currency: true,
      plan: true,
      billingPeriod: true,
      extraModules: true,
      subscriptionEndsAt: true,
      _count: { select: { subscriptionPayments: true } },
    },
    take: 100,
  });

  let sent = 0;

  for (const provider of due) {
    const endsAt = provider.subscriptionEndsAt;
    if (!endsAt) continue;

    const { subject, html, text } = renewalNoticeEmail({
      businessName: provider.businessName,
      ownerName: provider.ownerName,
      currency: provider.currency,
      plan: provider.plan,
      endsAt,
      // No payment ever recorded: the period ending is the free trial.
      trial: provider._count.subscriptionPayments === 0,
    });

    const result = await sendMail({ to: provider.email, subject, html, text });

    if (result.ok) {
      await prisma.provider.update({
        where: { id: provider.id },
        data: { renewalNoticeSentAt: now },
      });
      sent += 1;
    } else {
      errors.push(`renewal notice: ${result.error ?? "échec inconnu"}`);
    }
  }

  return sent;
}

/**
 * The warning before a period ends.
 *
 * It lists every package with its price and links to the full comparison,
 * rather than quoting only the current one: at the end of a trial on the top
 * package, she is choosing, not renewing, and the cheaper packages are a
 * reason to stay rather than to leave.
 */
export function renewalNoticeEmail(input: {
  businessName: string;
  ownerName: string;
  currency: string;
  plan: Plan;
  endsAt: Date;
  trial: boolean;
}): { subject: string; html: string; text: string } {
  const date = formatDate(input.endsAt);
  const current = planLabel(input.plan);

  const subject = input.trial
    ? "Votre essai gratuit se termine bientôt"
    : "Votre abonnement arrive à échéance";

  const intro = input.trial
    ? `Votre essai gratuit de l'offre ${current} se termine le ${date}. Pour continuer à recevoir vos réservations, choisissez l'offre qui vous convient.`
    : `Votre abonnement ${current} arrive à échéance le ${date}. Renouvelez-le pour garder votre site et vos réservations en ligne, ou changez d'offre si vos besoins ont évolué.`;

  const { html, text } = renderEmail({
    title: input.trial ? "Votre essai gratuit se termine" : "Votre abonnement arrive à échéance",
    preheader: `Plus que 7 jours, jusqu'au ${date}. Les offres et leurs tarifs à l'intérieur.`,
    businessName: input.businessName,
    blocks: [
      { kind: "paragraph", text: `Bonjour ${input.ownerName},` },
      { kind: "paragraph", text: intro },
      { kind: "heading", text: "Nos offres" },
      {
        kind: "facts",
        rows: PLAN_ORDER.map((plan): [string, string] => [
          `${PLANS[plan].emoji} ${PLANS[plan].name}${plan === input.plan ? (input.trial ? " (votre essai)" : " (votre offre)") : ""}`,
          `${formatMoney(priceFor(plan, "MONTHLY"), input.currency)} / mois`,
        ]),
      },
      {
        kind: "paragraph",
        text: PLAN_ORDER.map((plan) => `${PLANS[plan].name} : ${PLANS[plan].pitch}`).join(" "),
      },
      { kind: "button", label: "Comparer les offres", url: appUrl("/#tarifs") },
      {
        kind: "callout",
        text: `Sans paiement d'ici le ${date}, votre site et vos réservations en ligne seront suspendus. Vos données sont conservées : un règlement rétablit tout en l'état.`,
      },
      { kind: "button", label: "Payer mon abonnement", url: appUrl("/dashboard/abonnement") },
    ],
  });

  return { subject, html, text };
}

/**
 * The letter that goes with a suspension.
 *
 * Without it she finds her site gone and no word why. When the period ran out
 * unpaid, it says so and how to come back; when an administrator suspended an
 * account still paid up, money is not the reason, so it only invites her to
 * get in touch.
 */
export function suspensionNoticeEmail(input: {
  businessName: string;
  ownerName: string;
  currency: string;
  plan: Plan;
  /** The period ran out with nothing paid: the cause is the subscription. */
  lapsed: boolean;
  /** No payment ever recorded: the period that ran out was the free trial. */
  trial: boolean;
  endedAt: Date | null;
}): { subject: string; html: string; text: string } {
  const whatsapp = CONTACT.whatsapp;
  const contactLine = `Une question ? Écrivez-nous sur WhatsApp au ${CONTACT.phone}, nous vous répondons dans la journée.`;

  if (!input.lapsed) {
    const { html, text } = renderEmail({
      title: "Votre compte est suspendu",
      preheader: "Votre site et vos réservations en ligne sont en pause.",
      businessName: input.businessName,
      blocks: [
        { kind: "paragraph", text: `Bonjour ${input.ownerName},` },
        {
          kind: "paragraph",
          text: "Votre compte vient d'être suspendu : votre site et vos réservations en ligne ne sont plus visibles pour le moment. Vos données sont conservées.",
        },
        { kind: "paragraph", text: contactLine },
        { kind: "button", label: "Nous écrire sur WhatsApp", url: whatsapp },
      ],
    });
    return { subject: "Votre compte est suspendu", html, text };
  }

  const ended = input.endedAt ? ` le ${formatDate(input.endedAt)}` : "";
  const intro = input.trial
    ? `Votre essai gratuit de l'offre ${planLabel(input.plan)} s'est terminé${ended} et aucun paiement n'a été enregistré. Votre site et vos réservations en ligne sont donc suspendus.`
    : `Votre abonnement ${planLabel(input.plan)} a pris fin${ended} sans renouvellement. Votre site et vos réservations en ligne sont donc suspendus.`;

  const { html, text } = renderEmail({
    title: "Votre compte est suspendu",
    preheader: "Vos données sont intactes : un paiement rétablit tout aussitôt.",
    businessName: input.businessName,
    blocks: [
      { kind: "paragraph", text: `Bonjour ${input.ownerName},` },
      { kind: "paragraph", text: intro },
      {
        kind: "callout",
        text: "Rien n'est perdu : vos prestations, vos photos, vos clientes et vos rendez-vous sont conservés. Dès votre paiement, tout revient en ligne tel quel.",
      },
      { kind: "heading", text: "Nos offres" },
      {
        kind: "facts",
        rows: PLAN_ORDER.map((plan): [string, string] => [
          `${PLANS[plan].emoji} ${PLANS[plan].name}`,
          `${formatMoney(priceFor(plan, "MONTHLY"), input.currency)} / mois`,
        ]),
      },
      { kind: "button", label: "Réactiver mon compte", url: appUrl("/dashboard/abonnement") },
      {
        kind: "paragraph",
        text: `Vous préférez payer par Mobile Money, ou vous avez une question ? Écrivez-nous sur WhatsApp au ${CONTACT.phone} : nous enregistrons votre paiement dans la journée.`,
      },
      { kind: "button", label: "Nous écrire sur WhatsApp", url: whatsapp },
    ],
  });

  return { subject: "Votre compte est suspendu", html, text };
}

/**
 * Tell a provider her account was just suspended. Never throws: a letter that
 * fails must not undo or block the suspension itself.
 */
export async function sendSuspensionNotice(
  providerId: string,
  now: Date = new Date(),
): Promise<{ ok: boolean; error?: string }> {
  try {
    const provider = await prisma.provider.findUniqueOrThrow({
      where: { id: providerId },
      select: {
        email: true,
        businessName: true,
        ownerName: true,
        currency: true,
        plan: true,
        subscriptionEndsAt: true,
        _count: { select: { subscriptionPayments: true } },
      },
    });

    const { subject, html, text } = suspensionNoticeEmail({
      businessName: provider.businessName,
      ownerName: provider.ownerName,
      currency: provider.currency,
      plan: provider.plan,
      lapsed: provider.subscriptionEndsAt !== null && provider.subscriptionEndsAt <= now,
      trial: provider._count.subscriptionPayments === 0,
      endedAt: provider.subscriptionEndsAt,
    });

    const result = await sendMail({ to: provider.email, subject, html, text });
    return result.ok ? { ok: true } : { ok: false, error: result.error ?? "échec inconnu" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}
