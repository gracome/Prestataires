import { z } from "zod";

/**
 * Environment configuration.
 *
 * Parsing is lazy so that importing this module never throws at build time;
 * a missing variable only surfaces when the feature that needs it is used.
 */

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  DATABASE_URL: z.string().min(1),

  /** Public origin used to build absolute links in emails. */
  APP_URL: z.string().url().default("http://localhost:3000"),

  /**
   * What a provider has to create at her registrar to point her own domain
   * here. The two records are shown to her in the settings, so a wrong value
   * is a support call, not a bug report: she types it, waits, and nothing
   * happens.
   *
   * The defaults are what Vercel documents for a project on its platform: an
   * A record at the apex, because the DNS protocol forbids a CNAME there, and
   * a CNAME for www. The CNAME target is issued per project, so the exact one
   * is on the domain screen of the hosting dashboard and belongs in the
   * environment rather than in the source.
   */
  DNS_APEX_IP: z.string().default("76.76.21.21"),
  DNS_CNAME_TARGET: z.string().default("cname.vercel-dns.com"),

  /** 32-byte key, hex or base64, used for AES-256-GCM at-rest encryption. */
  ENCRYPTION_KEY: z.string().min(32),

  /** Shared secret required by the scheduled-job endpoints. */
  CRON_SECRET: z.string().min(16).optional(),

  /**
   * Protects the scheduled database copy. Without it no backup is taken: a copy
   * of every customer's contact details is not something to write in the
   * clear because a variable was missing.
   */
  BACKUP_PASSPHRASE: z.string().min(16).optional(),
  /** Where the encrypted copy is sent. Off the platform, on purpose. */
  BACKUP_EMAIL: z.string().email().optional(),

  SESSION_COOKIE_NAME: z.string().default("prestataire_session"),
  /** How long a session may live at most, however much it is used. */
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24 * 7),
  /**
   * How long a session may sit unused before it stops working.
   *
   * Twelve hours: long enough that a provider who closes the dashboard after
   * her last client still finds it open the next morning, short enough that a
   * window left on a borrowed phone is dead by then. The absolute TTL above
   * still applies on top — this only ends sessions earlier, never later.
   */
  SESSION_IDLE_HOURS: z.coerce.number().int().positive().default(12),

  // --- File storage -------------------------------------------------------
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./storage"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),

  // --- Email --------------------------------------------------------------
  MAIL_DRIVER: z.enum(["console", "smtp", "resend"]).default("console"),
  MAIL_FROM: z.string().default("BeautyPrest <no-reply@example.com>"),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().optional(),
  SMTP_SECURE: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true" || v === "1")
    .default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),

  // --- Web push -----------------------------------------------------------
  // A VAPID key pair identifies this application to the browsers' push
  // services. Generate one with: npm run push:keys
  // Absent, the application runs and simply never offers notifications.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  /// mailto: address a push service can reach you on if it needs to.
  VAPID_SUBJECT: z.string().optional(),

  // --- Public demo --------------------------------------------------------
  /// The provider whose site and dashboard anyone may walk through, and the
  /// account /demo signs a visitor into. Unset, the demo door does not exist:
  /// that is the safe default, since it is a public way into one real account.
  DEMO_SLUG: z.string().optional(),
  DEMO_EMAIL: z.string().optional(),

  // --- Google Calendar ----------------------------------------------------
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),

  // --- Subscription payments ----------------------------------------------
  // The platform's own FedaPay account, which receives what providers pay for
  // their subscription. Distinct from each provider's account, which receives
  // her customers' deposits. Left empty, the subscription page explains how
  // to pay instead of offering a button that would fail.
  PLATFORM_FEDAPAY_SECRET_KEY: z.string().optional(),
  PLATFORM_FEDAPAY_MODE: z.enum(["SANDBOX", "LIVE"]).default("SANDBOX"),
  PLATFORM_FEDAPAY_WEBHOOK_SECRET: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;

  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** Test helper: forget the parsed cache. */
export function resetEnvCache(): void {
  cached = null;
}

export function appUrl(path = "/"): string {
  const base = env().APP_URL.replace(/\/+$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

export function isProduction(): boolean {
  return env().NODE_ENV === "production";
}
