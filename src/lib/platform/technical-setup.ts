import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { env } from "@/lib/env";
import { checkCredentials, FedaPayError } from "@/lib/payments/fedapay";
import { loadGatewayAccountRaw } from "@/lib/payments/gateway";
import { fieldErrors, type ActionState } from "@/lib/validation";

/**
 * The two pieces of plumbing nobody should be asked to do themselves.
 *
 * A provider sells haircuts. She was being asked to create DNS records at a
 * registrar, and to paste an API key, a secret key and a webhook signing
 * secret into a form, then to go back into FedaPay and declare a callback
 * address. Every one of those is a step where a wrong character looks exactly
 * like a working one until a customer's deposit goes missing.
 *
 * So the work moved to the platform side. These functions hold the rules;
 * the administration calls them for one provider's account, and her own
 * settings only report the result. They take a provider id rather than
 * reading the session, because the person doing the work is no longer the
 * person it is done for.
 *
 * Nothing here checks who is calling. Each caller guards first: the admin
 * actions behind the platform admin guard.
 */

// ---------------------------------------------------------------------------
// Custom domain
// ---------------------------------------------------------------------------

/**
 * A hostname, as somebody would type it.
 *
 * Deliberately narrow: labels of letters, digits and hyphens, at least two of
 * them, no scheme, no path, no port. Anything looser and the middleware would
 * be asked to match on something that can never arrive in a Host header.
 */
const HOSTNAME =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

const domainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    // A pasted address is the common case, so take the host out of it rather
    // than refusing something that is reasonably the domain.
    .transform((value) => value.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .transform((value) => value.replace(/^www\./, ""))
    .refine((value) => value === "" || HOSTNAME.test(value), {
      message: "Indiquez un domaine valide, par exemple mon-salon.com",
    }),
});

export async function setCustomDomain(
  providerId: string,
  raw: unknown,
): Promise<ActionState> {
  const parsed = domainSchema.safeParse({ domain: raw });
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0].message,
      errors: fieldErrors(parsed.error),
    };
  }

  const domain = parsed.data.domain || null;

  if (domain) {
    // The platform's own host would make the site route to itself and take
    // every other provider down with it.
    const platformHost = new URL(env().APP_URL).host
      .toLowerCase()
      .replace(/^www\./, "");
    if (domain === platformHost || domain.endsWith(".vercel.app")) {
      return {
        status: "error",
        message: "Ce domaine est celui de la plateforme.",
      };
    }
  }

  try {
    await prisma.provider.update({
      where: { id: providerId },
      data: { customDomain: domain },
    });
  } catch (error) {
    // Unique violation: another account already claims it.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return {
        status: "error",
        message: "Ce domaine est déjà utilisé par une autre activité.",
      };
    }
    throw error;
  }

  revalidateBoth(providerId);

  return {
    status: "success",
    message: domain
      ? `${domain} est enregistré. Il reste le DNS chez le registrar, et le domaine à déclarer chez l'hébergeur.`
      : "Domaine personnalisé retiré.",
  };
}

// ---------------------------------------------------------------------------
// Payment gateway
// ---------------------------------------------------------------------------

const gatewaySchema = z.object({
  mode: z.enum(["SANDBOX", "LIVE"]),
  publicKey: z.string().trim().min(8, "Clé publique manquante."),
  secretKey: z.string().trim().optional(),
  webhookSecret: z.string().trim().optional(),
});

/**
 * Record the provider's own FedaPay keys.
 *
 * Saving never switches the gateway on. Keys are recorded, then tested, then
 * enabled, so no customer is ever sent to a payment page that has not been
 * proven to work.
 *
 * A blank secret means "leave the one already stored": the form cannot show
 * it back, and asking for it again on every edit would invite pasting the
 * wrong one.
 */
export async function saveGatewayKeys(
  providerId: string,
  raw: {
    mode: unknown;
    publicKey: unknown;
    secretKey?: unknown;
    webhookSecret?: unknown;
  },
): Promise<ActionState> {
  const parsed = gatewaySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0].message,
      errors: fieldErrors(parsed.error),
    };
  }

  const existing = await prisma.paymentGatewayAccount.findUnique({
    where: { providerId },
    select: { id: true },
  });

  if (!existing && !parsed.data.secretKey) {
    return { status: "error", message: "Clé secrète manquante." };
  }

  const secrets = {
    ...(parsed.data.secretKey
      ? { secretKeyEncrypted: encryptSecret(parsed.data.secretKey) }
      : {}),
    ...(parsed.data.webhookSecret
      ? { webhookSecretEncrypted: encryptSecret(parsed.data.webhookSecret) }
      : {}),
  };

  await prisma.paymentGatewayAccount.upsert({
    where: { providerId },
    create: {
      providerId,
      mode: parsed.data.mode,
      publicKey: parsed.data.publicKey,
      secretKeyEncrypted: encryptSecret(parsed.data.secretKey!),
      ...(parsed.data.webhookSecret
        ? { webhookSecretEncrypted: encryptSecret(parsed.data.webhookSecret) }
        : {}),
    },
    update: {
      mode: parsed.data.mode,
      publicKey: parsed.data.publicKey,
      // Changed keys are unproven again, so the gateway goes back off rather
      // than staying live on credentials nobody has tested.
      ...(Object.keys(secrets).length > 0 ? { enabled: false } : {}),
      lastError: null,
      ...secrets,
    },
  });

  revalidateBoth(providerId);
  return { status: "success", message: "Clés enregistrées." };
}

/**
 * Try the keys against FedaPay, and switch the gateway on if they work.
 *
 * One button. Testing and enabling are the same act because enabling without
 * testing is the mistake worth designing out.
 */
export async function testGateway(providerId: string): Promise<ActionState> {
  const account = await loadGatewayAccountRaw(providerId);
  if (!account) {
    return { status: "error", message: "Enregistrez d'abord les clés." };
  }

  try {
    await checkCredentials(account);
  } catch (error) {
    const message =
      error instanceof FedaPayError
        ? error.message
        : "FedaPay n'a pas répondu comme attendu.";

    await prisma.paymentGatewayAccount.update({
      where: { providerId },
      data: { enabled: false, lastError: message, lastCheckedAt: new Date() },
    });

    revalidateBoth(providerId);
    return { status: "error", message };
  }

  await prisma.paymentGatewayAccount.update({
    where: { providerId },
    data: { enabled: true, lastError: null, lastCheckedAt: new Date() },
  });

  revalidateBoth(providerId);
  return {
    status: "success",
    message:
      account.mode === "LIVE"
        ? "Paiement en ligne activé. Ses clientes peuvent régler leur acompte."
        : "Clés valides en environnement de test. Passez en mode réel quand le compte FedaPay est validé.",
  };
}

export async function disableGateway(providerId: string): Promise<void> {
  await prisma.paymentGatewayAccount.updateMany({
    where: { providerId },
    data: { enabled: false },
  });
  revalidateBoth(providerId);
}

/**
 * Her settings report what was set up for her, so her screen is as stale as
 * the administration's after a change. Both are refreshed together rather
 * than leaving one of them to be noticed later.
 */
function revalidateBoth(providerId: string): void {
  revalidatePath("/dashboard/parametres");
  revalidatePath(`/admin/prestataires/${providerId}`);
}
