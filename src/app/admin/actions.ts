"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { z } from "zod";
import { requirePlatformAdminApi } from "@/lib/auth/guard";
import { prisma } from "@/lib/db";
import { recordSubscriptionPayment, sendSuspensionNotice } from "@/lib/plans/subscription";
import { expandRequirements } from "@/lib/plans/catalogue";
import {
  createSession,
  destroySession,
  getSessionContext,
} from "@/lib/auth/session";
import {
  PlatformError,
  changeProviderEmail,
  createProvider,
  resetProviderPassword,
  setProviderStatus,
} from "@/lib/platform/providers";
import { getActivity, isActivityId } from "@/lib/platform/activities";
import {
  disableGateway,
  saveGatewayKeys,
  setCustomDomain,
  testGateway,
} from "@/lib/platform/technical-setup";
import type { ActionState as SetupState } from "@/lib/validation";

/**
 * Platform administration.
 *
 * Every action here goes through `requirePlatformAdminApi` and writes an audit
 * entry. An administrator's power over a provider account is real, so it is
 * never silent: the trail is what makes it acceptable to hold that power.
 */

export type ActionState =
  | { status: "idle" }
  | { status: "error"; message: string; field?: string }
  | { status: "success"; message: string; secret?: { email: string; password: string } };

async function clientIp(): Promise<string | null> {
  const list = await headers();
  const forwarded = list.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() ?? null;
}

async function record(
  adminId: string,
  action: string,
  providerId: string | null,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      providerId,
      userId: adminId,
      action,
      entityType: "Provider",
      entityId: providerId,
      metadata: metadata as never,
      ipAddress: await clientIp(),
    },
  });
}

// ---------------------------------------------------------------------------

const HEX = /^#[0-9a-fA-F]{6}$/;
const colour = z.string().regex(HEX, "Couleur invalide.").optional().or(z.literal(""));

const createSchema = z.object({
  businessName: z.string().min(2, "Le nom de l'activité est requis."),
  ownerName: z.string().min(2, "Le nom de la responsable est requis."),
  email: z.string().email("Adresse e-mail invalide."),
  slug: z.string().optional(),
  phone: z.string().optional(),
  whatsappPhone: z.string().optional(),
  addressLine: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  timezone: z.string().optional(),
  currency: z.string().optional(),
  activity: z.string().optional(),
  tagline: z.string().optional(),
  description: z.string().optional(),
  primaryColor: colour,
  accentColor: colour,
  backgroundColor: colour,
  seedCatalogue: z.string().optional(),
});

export async function createProviderAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { admin } = await requirePlatformAdminApi();

  const parsed = createSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      status: "error",
      message: issue.message,
      field: String(issue.path[0] ?? ""),
    };
  }

  const activity = isActivityId(parsed.data.activity ?? "")
    ? parsed.data.activity
    : undefined;

  // An empty colour field means "keep the trade's own", not "black".
  const palette = Object.fromEntries(
    (
      ["primaryColor", "accentColor", "backgroundColor"] as const
    )
      .map((key) => [key, parsed.data[key]])
      .filter(([, value]) => typeof value === "string" && value !== ""),
  );

  try {
    const created = await createProvider({
      ...parsed.data,
      activity: activity as never,
      palette,
      // An unchecked checkbox is simply absent from the form data.
      seedCatalogue: parsed.data.seedCatalogue === "on",
    });

    await record(admin.id, "platform.provider.created", created.provider.id, {
      slug: created.provider.slug,
      businessName: created.provider.businessName,
      activity: getActivity(activity).label,
    });

    revalidatePath("/admin/prestataires");
    revalidatePath("/admin");

    return {
      status: "success",
      message: created.delivery.sent
        ? `${created.provider.businessName} est créée. Ses identifiants viennent de lui être envoyés à ${created.email}.`
        : `${created.provider.businessName} est créée, mais l'e-mail n'est pas parti : ${created.delivery.reason} Transmettez-lui ce mot de passe par un canal privé, il ne sera plus affiché.`,
      secret: { email: created.email, password: created.password },
    };
  } catch (error) {
    if (error instanceof PlatformError) {
      return { status: "error", message: error.message, field: error.field };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------

const statusSchema = z.object({
  providerId: z.string().min(1),
  status: z.enum(["ACTIVE", "DRAFT", "SUSPENDED"]),
});

export async function setStatusAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { admin } = await requirePlatformAdminApi();

  const parsed = statusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Requête invalide." };
  }

  const provider = await prisma.provider.findUnique({
    where: { id: parsed.data.providerId },
    select: { id: true, businessName: true, status: true },
  });
  if (!provider) return { status: "error", message: "Activité introuvable." };

  await setProviderStatus(provider.id, parsed.data.status);
  await record(admin.id, "platform.provider.status", provider.id, {
    from: provider.status,
    to: parsed.data.status,
  });

  // She is told, so her site does not just vanish without a word.
  const justSuspended = parsed.data.status === "SUSPENDED" && provider.status !== "SUSPENDED";
  const notice = justSuspended ? await sendSuspensionNotice(provider.id) : null;

  revalidatePath(`/admin/prestataires/${provider.id}`);
  revalidatePath("/admin/prestataires");
  revalidatePath("/admin");

  const wording: Record<string, string> = {
    ACTIVE: "réactivée",
    DRAFT: "repassée en brouillon",
    SUSPENDED: "suspendue, ses sessions ont été fermées",
  };

  return {
    status: "success",
    message:
      `${provider.businessName} est ${wording[parsed.data.status]}.` +
      (notice ? (notice.ok ? " Un e-mail l'en a informée." : " L'e-mail pour l'en informer n'a pas pu partir.") : ""),
  };
}

// ---------------------------------------------------------------------------

export async function resetPasswordAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { admin } = await requirePlatformAdminApi();

  const providerId = String(formData.get("providerId") ?? "");
  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { id: true, businessName: true },
  });
  if (!provider) return { status: "error", message: "Activité introuvable." };

  try {
    const reset = await resetProviderPassword(provider.id);
    await record(admin.id, "platform.provider.password_reset", provider.id);

    return {
      status: "success",
      message: reset.delivery.sent
        ? `Nouveau mot de passe envoyé à ${reset.email}. Les sessions ouvertes ont été fermées.`
        : `Nouveau mot de passe généré, mais l'e-mail n'est pas parti : ${reset.delivery.reason} Les sessions ouvertes ont été fermées, et ce mot de passe ne sera plus affiché.`,
      secret: { email: reset.email, password: reset.password },
    };
  } catch (error) {
    if (error instanceof PlatformError) {
      return { status: "error", message: error.message };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------

/**
 * Open a support session on a provider's account.
 *
 * The administrator's own session is closed first, so there is never a moment
 * where one browser holds both. Coming back out means signing in again, which
 * is a deliberate friction: borrowing an account should not feel like a tab.
 */
export async function impersonateAction(formData: FormData): Promise<void> {
  const { admin } = await requirePlatformAdminApi();

  const providerId = String(formData.get("providerId") ?? "");
  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { id: true, businessName: true },
  });
  if (!provider) throw new Error("Activité introuvable.");

  const target = await prisma.user.findFirst({
    where: { providerId: provider.id, role: "PROVIDER", active: true },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true },
  });
  if (!target) throw new Error("Cette activité n'a aucun compte actif.");

  await record(admin.id, "platform.impersonation.started", provider.id, {
    targetUserId: target.id,
    targetEmail: target.email,
  });

  const list = await headers();
  await destroySession();
  await createSession(target.id, {
    userAgent: list.get("user-agent"),
    ipAddress: await clientIp(),
    impersonatorId: admin.id,
  });

  redirect("/dashboard");
}

/**
 * End a support session and return to the sign-in screen.
 *
 * No platform guard here on purpose: while borrowed, the session belongs to
 * the provider, and the guard would refuse the very person trying to step back
 * out. Destroying the session revokes it, which is what closes the visit in
 * the record the provider reads.
 */
export async function stopImpersonationAction(): Promise<void> {
  const context = await getSessionContext();

  if (context?.impersonator) {
    await prisma.auditLog.create({
      data: {
        providerId: context.user.providerId,
        userId: context.impersonator.id,
        action: "platform.impersonation.ended",
        entityType: "Provider",
        entityId: context.user.providerId,
        ipAddress: await clientIp(),
      },
    });
  }

  await destroySession();
  redirect("/login?next=%2Fadmin");
}

// ---------------------------------------------------------------------------

const updateSchema = z.object({
  providerId: z.string().min(1),
  businessName: z.string().min(2, "Le nom de l'activité est requis."),
  ownerName: z.string().min(2, "Le nom de la responsable est requis."),
  email: z.string().trim().toLowerCase().email("Adresse e-mail invalide."),
  sendCredentials: z.literal("on").optional(),
  tagline: z.string().optional(),
  description: z.string().optional(),
  phone: z.string().optional(),
  whatsappPhone: z.string().optional(),
  addressLine: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  timezone: z.string().optional(),
  currency: z.string().optional(),
  primaryColor: colour,
  secondaryColor: colour,
  accentColor: colour,
  backgroundColor: colour,
});

/**
 * Edit a provider's account from the platform.
 *
 * Her identity, her contact details, her locale and her palette: the account's
 * own configuration, which the platform is entitled to set up for her. This is
 * not a hole in the data rule. Nothing here reads a customer, an appointment
 * or a payment, and reaching those still means opening a recorded session.
 */
export async function updateProviderAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { admin } = await requirePlatformAdminApi();

  const parsed = updateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      status: "error",
      message: issue.message,
      field: String(issue.path[0] ?? ""),
    };
  }

  const data = parsed.data;
  const provider = await prisma.provider.findUnique({
    where: { id: data.providerId },
    select: { id: true, businessName: true, email: true },
  });
  if (!provider) return { status: "error", message: "Activité introuvable." };

  // A new address is checked before anything is written, so a taken address
  // does not leave the rest of the form half saved.
  const emailChanged = data.email !== provider.email.toLowerCase();
  if (emailChanged) {
    const taken = await prisma.user.findFirst({
      where: { email: data.email, NOT: { providerId: provider.id } },
      select: { id: true },
    });
    if (taken) {
      return { status: "error", message: "Un autre compte utilise déjà cette adresse e-mail.", field: "email" };
    }
  }

  const text = (value: string | undefined) => value?.trim() || null;

  await prisma.provider.update({
    where: { id: provider.id },
    data: {
      businessName: data.businessName.trim(),
      ownerName: data.ownerName.trim(),
      tagline: text(data.tagline),
      description: text(data.description),
      phone: text(data.phone),
      whatsappPhone: text(data.whatsappPhone),
      addressLine: text(data.addressLine),
      city: text(data.city),
      country: text(data.country),
      timezone: data.timezone?.trim() || undefined,
      currency: data.currency?.trim().toUpperCase() || undefined,
    },
  });

  // Only the colours that were filled in are written, so clearing a field
  // leaves the current colour alone rather than blanking the site.
  const palette = Object.fromEntries(
    (["primaryColor", "secondaryColor", "accentColor", "backgroundColor"] as const)
      .map((key) => [key, data[key]])
      .filter(([, value]) => typeof value === "string" && value !== ""),
  );

  if (Object.keys(palette).length > 0) {
    await prisma.theme.upsert({
      where: { providerId: provider.id },
      create: { providerId: provider.id, ...palette },
      update: palette,
    });
  }

  await record(admin.id, "platform.provider.updated", provider.id, {
    businessName: data.businessName.trim(),
  });

  revalidatePath(`/admin/prestataires/${provider.id}`);
  revalidatePath("/admin/prestataires");

  // The address is both where she is notified and how she signs in; changing
  // it here changes both, and the new address is told straight away.
  if (emailChanged || data.sendCredentials) {
    try {
      const change = await changeProviderEmail(provider.id, data.email, {
        sendCredentials: Boolean(data.sendCredentials),
      });
      await record(admin.id, "platform.provider.email_changed", provider.id, { email: change.email });

      const what = change.password ? "ses nouveaux identifiants" : "un e-mail de confirmation";
      return {
        status: "success",
        message: change.delivery.sent
          ? `Fiche enregistrée. ${what[0].toUpperCase()}${what.slice(1)} envoyé${change.password ? "s" : ""} à ${change.email}.`
          : `Fiche enregistrée, mais l'e-mail n'est pas parti : ${change.delivery.reason}`,
        secret: change.password ? { email: change.email, password: change.password } : undefined,
      };
    } catch (error) {
      if (error instanceof PlatformError) return { status: "error", message: error.message, field: error.field };
      throw error;
    }
  }

  return { status: "success", message: "Fiche enregistrée." };
}

// ---------------------------------------------------------------------------
// Subscription
// ---------------------------------------------------------------------------

const PLAN_VALUES = ["ESSENTIEL", "RENDEZ_VOUS", "BUSINESS"] as const;
const PERIOD_VALUES = ["MONTHLY", "YEARLY"] as const;
const FEATURE_VALUES = [
  "BOOKING",
  "DEPOSITS",
  "STAFF",
  "GOOGLE_CALENDAR",
  "QUOTES",
  "REPORTS",
  "TILL",
  "REMINDERS",
  "CUSTOM_DOMAIN",
] as const;

const subscriptionSchema = z.object({
  providerId: z.string().min(1),
  plan: z.enum(PLAN_VALUES),
  billingPeriod: z.enum(PERIOD_VALUES),
});

/**
 * Change what an account is subscribed to, without taking money.
 *
 * Used to correct a mistake, to grant a trial, or to move someone between
 * packages mid-period. Recording a payment is the other action: this one
 * never moves the end date, so an adjustment cannot silently buy time.
 */
export async function setSubscriptionAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { admin } = await requirePlatformAdminApi();

  const parsed = subscriptionSchema.safeParse({
    providerId: formData.get("providerId"),
    plan: formData.get("plan"),
    billingPeriod: formData.get("billingPeriod"),
  });
  if (!parsed.success) {
    return { status: "error", message: "Requête invalide." };
  }

  // A module arrives with whatever it depends on, so a stored subscription is
  // never a combination that cannot work.
  const extraModules = expandRequirements(
    FEATURE_VALUES.filter((feature) => formData.get(`module:${feature}`) === "on"),
  );

  const provider = await prisma.provider.findUnique({
    where: { id: parsed.data.providerId },
    select: { id: true, businessName: true, plan: true, extraModules: true },
  });
  if (!provider) return { status: "error", message: "Activité introuvable." };

  await prisma.provider.update({
    where: { id: provider.id },
    data: {
      plan: parsed.data.plan,
      billingPeriod: parsed.data.billingPeriod,
      extraModules,
    },
  });

  await record(admin.id, "platform.provider.subscription", provider.id, {
    from: { plan: provider.plan, extraModules: provider.extraModules },
    to: { plan: parsed.data.plan, extraModules },
  });

  revalidatePath(`/admin/prestataires/${provider.id}`);
  revalidatePath("/admin/prestataires");

  return {
    status: "success",
    message: `Abonnement de ${provider.businessName} mis à jour.`,
  };
}

const paymentSchema = z.object({
  providerId: z.string().min(1),
  amount: z.coerce.number().int().min(0).optional(),
  method: z.enum(["CASH", "MOBILE_MONEY", "CARD", "BANK_TRANSFER", "OTHER"]),
  note: z.string().trim().max(500).optional(),
});

/**
 * Record a payment received and extend the paid period.
 *
 * The amount defaults to the price of what the account is subscribed to, so
 * the common case is one button. It stays editable because a real payment is
 * sometimes a rounded figure, a part payment or a negotiated price, and the
 * record has to match what actually changed hands.
 */
export async function recordPaymentAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const { admin } = await requirePlatformAdminApi();

  const parsed = paymentSchema.safeParse({
    providerId: formData.get("providerId"),
    amount: formData.get("amount") || undefined,
    method: formData.get("method"),
    note: formData.get("note") || undefined,
  });
  if (!parsed.success) {
    return { status: "error", message: "Requête invalide." };
  }

  const provider = await prisma.provider.findUnique({
    where: { id: parsed.data.providerId },
    select: {
      id: true,
      businessName: true,
      plan: true,
      billingPeriod: true,
      extraModules: true,
    },
  });
  if (!provider) return { status: "error", message: "Activité introuvable." };

  const { periodEndsAt, amount } = await recordSubscriptionPayment({
    providerId: provider.id,
    plan: provider.plan,
    billingPeriod: provider.billingPeriod,
    extraModules: provider.extraModules,
    amount: parsed.data.amount,
    method: parsed.data.method,
    note: parsed.data.note,
    recordedById: admin.id,
  });

  await record(admin.id, "platform.provider.payment", provider.id, {
    amount,
    periodEndsAt: periodEndsAt.toISOString(),
  });

  revalidatePath(`/admin/prestataires/${provider.id}`);
  revalidatePath("/admin/prestataires");
  revalidatePath("/admin");

  return {
    status: "success",
    message: `Paiement enregistré. Abonnement valable jusqu'au ${new Intl.DateTimeFormat(
      "fr-FR",
      { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" },
    ).format(periodEndsAt)}.`,
  };
}

// ---------------------------------------------------------------------------
// Technical setup, done for the provider rather than by her
// ---------------------------------------------------------------------------
//
// Her own domain and her FedaPay keys used to be two forms in her settings.
// Creating DNS records at a registrar, and pasting three secrets, is not work
// to hand to somebody who sells haircuts: every step is one where a wrong
// character looks exactly like a working one until a deposit goes missing.
//
// The rules live in lib/platform/technical-setup.ts. These are the four
// actions the administration calls, each guarded and each recorded, because
// writing a payment credential into somebody else's account is exactly the
// kind of power that has to leave a trail.

export async function adminSetCustomDomainAction(
  _state: SetupState,
  formData: FormData,
): Promise<SetupState> {
  const { admin } = await requirePlatformAdminApi();
  const providerId = String(formData.get("providerId") ?? "");
  if (!providerId) return { status: "error", message: "Requête invalide." };

  const result = await setCustomDomain(providerId, formData.get("domain"));

  if (result.status === "success") {
    await record(admin.id, "platform.provider.domain", providerId, {
      domain: String(formData.get("domain") ?? "") || null,
    });
    revalidatePath(`/admin/prestataires/${providerId}`);
  }

  return result;
}

export async function adminSaveGatewayAction(
  _state: SetupState,
  formData: FormData,
): Promise<SetupState> {
  const { admin } = await requirePlatformAdminApi();
  const providerId = String(formData.get("providerId") ?? "");
  if (!providerId) return { status: "error", message: "Requête invalide." };

  const result = await saveGatewayKeys(providerId, {
    mode: formData.get("mode"),
    publicKey: formData.get("publicKey"),
    secretKey: formData.get("secretKey") || undefined,
    webhookSecret: formData.get("webhookSecret") || undefined,
  });

  if (result.status === "success") {
    // The keys themselves never go in the trail. What was changed does.
    await record(admin.id, "platform.provider.gateway.keys", providerId, {
      mode: formData.get("mode"),
      secretKeyChanged: Boolean(formData.get("secretKey")),
      webhookSecretChanged: Boolean(formData.get("webhookSecret")),
    });
    revalidatePath(`/admin/prestataires/${providerId}`);
  }

  return result;
}

export async function adminTestGatewayAction(
  _state: SetupState,
  formData: FormData,
): Promise<SetupState> {
  const { admin } = await requirePlatformAdminApi();
  const providerId = String(formData.get("providerId") ?? "");
  if (!providerId) return { status: "error", message: "Requête invalide." };

  const result = await testGateway(providerId);

  await record(admin.id, "platform.provider.gateway.test", providerId, {
    ok: result.status === "success",
  });
  revalidatePath(`/admin/prestataires/${providerId}`);

  return result;
}

export async function adminDisableGatewayAction(formData: FormData): Promise<void> {
  const { admin } = await requirePlatformAdminApi();
  const providerId = String(formData.get("providerId") ?? "");
  if (!providerId) return;

  await disableGateway(providerId);
  await record(admin.id, "platform.provider.gateway.disabled", providerId);
  revalidatePath(`/admin/prestataires/${providerId}`);
}
