import { prisma } from "@/lib/db";
import { featureWhere } from "@/lib/auth/features";
import {
  sendRenewalNotices,
  suspendLapsedSubscriptions,
} from "@/lib/plans/subscription";
import {
  completePastAppointments,
  releaseExpiredAppointments,
} from "@/lib/booking/expiration";
import { RESCHEDULED_BY_CUSTOMER } from "@/lib/booking/reservation";
import { notifyAppointment } from "@/lib/notifications/dispatch";
import { purgeExpiredSessions } from "@/lib/auth/session";
import { syncBusyPeriods } from "@/lib/google/calendar";

/**
 * Scheduled maintenance (cahier des charges sections 12 and 31).
 *
 * Run this every few minutes. It is safe to run concurrently: each step either
 * uses a guarded update or the notification dedupe key, so two overlapping runs
 * cannot expire the same booking twice or send the same email twice.
 */

export type JobReport = {
  expired: number;
  expiryEmails: number;
  completed: number;
  remindersSent: number;
  reviewRequests: number;
  calendarsSynced: number;
  sessionsPurged: number;
  jobRunsPurged: number;
  subscriptionsSuspended: number;
  renewalNotices: number;
  durationMs: number;
  errors: string[];
};

/**
 * How long a job run is worth keeping.
 *
 * This table writes a row every five minutes, for ever, and nothing was
 * reading the old ones: it had grown to 4 406 rows out of 4 935 in the whole
 * database — nine tenths of every backup was the log of the thing that takes
 * the backup.
 *
 * A week, because of the arithmetic: 288 runs a day means a month of
 * successes is 8 600 rows, which is larger than the rest of the database put
 * together and is still just a list of mornings when nothing happened. A week
 * covers "it broke last Monday and I am looking now", which is the longest
 * anybody has ever waited to look.
 *
 * Failures are kept for three months. They are rare, they are the only rows
 * anybody ever comes back to, and keeping them costs nothing next to the
 * successes they sat among.
 */
const KEEP_SUCCESS_DAYS = 7;
const KEEP_FAILURE_DAYS = 90;

async function purgeOldJobRuns(now: Date): Promise<number> {
  const before = (days: number) =>
    new Date(now.getTime() - days * 24 * 3_600_000);

  const result = await prisma.jobRun.deleteMany({
    where: {
      OR: [
        { succeeded: true, startedAt: { lt: before(KEEP_SUCCESS_DAYS) } },
        { succeeded: { not: true }, startedAt: { lt: before(KEEP_FAILURE_DAYS) } },
      ],
    },
  });

  return result.count;
}

export async function runScheduledJobs(
  options: { now?: Date; syncCalendars?: boolean; sendReminders?: boolean } = {},
): Promise<JobReport> {
  const started = Date.now();
  const now = options.now ?? new Date();
  const errors: string[] = [];

  const run = await prisma.jobRun.create({
    data: { name: "scheduled-maintenance" },
    select: { id: true },
  });

  let expired = 0;
  let expiryEmails = 0;
  let completed = 0;
  let remindersSent = 0;
  let reviewRequests = 0;
  let calendarsSynced = 0;
  let sessionsPurged = 0;
  let jobRunsPurged = 0;
  let subscriptionsSuspended = 0;
  let renewalNotices = 0;

  try {
    // 1. Release lapsed holds and unverified proofs.
    const release = await releaseExpiredAppointments({ now, limit: 1000 });
    expired = release.expiredIds.length;

    // 2. Tell the customers whose booking expired. This also picks up rows
    //    expired lazily by a page load, since the dedupe key makes the send
    //    idempotent and the query is not limited to this run's ids.
    expiryEmails = await sendExpiryEmails(now, errors);

    // 3. Close out appointments whose time has passed.
    const closed = await completePastAppointments({ now, limit: 1000 });
    completed = closed.completedIds.length;

    // 4. Reminders, when enabled.
    if (options.sendReminders !== false) {
      remindersSent = await sendReminders(now, errors);
    }

    // 4b. Ask for an opinion once the appointment is behind her.
    reviewRequests = await sendReviewRequests(now, errors);

    // 5. Refresh Google busy periods.
    if (options.syncCalendars !== false) {
      calendarsSynced = await syncCalendars(errors);
    }

    // 6. Subscriptions: warn before the period ends, withdraw access after.
    //    Suspension is the existing lever, so a lapsed account disappears from
    //    the public site and every booking route without anything else to do.
    renewalNotices = await sendRenewalNotices(now, errors);
    subscriptionsSuspended = await suspendLapsedSubscriptions(now, errors);

    // 7. Housekeeping.
    sessionsPurged = await purgeExpiredSessions();
    jobRunsPurged = await purgeOldJobRuns(now);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  const report: JobReport = {
    expired,
    expiryEmails,
    completed,
    remindersSent,
    reviewRequests,
    calendarsSynced,
    sessionsPurged,
    jobRunsPurged,
    subscriptionsSuspended,
    renewalNotices,
    durationMs: Date.now() - started,
    errors,
  };

  await prisma.jobRun.update({
    where: { id: run.id },
    data: {
      finishedAt: new Date(),
      succeeded: errors.length === 0,
      detail: report as unknown as object,
    },
  });

  return report;
}

/**
 * Notify customers of bookings that expired recently and have not yet been
 * told. The notification log is the source of truth for "already told".
 */
async function sendExpiryEmails(now: Date, errors: string[]): Promise<number> {
  const since = new Date(now.getTime() - 24 * 3_600_000);

  const candidates = await prisma.appointment.findMany({
    where: {
      status: "EXPIRED",
      updatedAt: { gte: since },
      customerEmail: { not: null },
      notifications: {
        none: { template: "customer.booking.expired" },
      },
    },
    select: { id: true },
    take: 200,
  });

  let sent = 0;
  for (const candidate of candidates) {
    const result = await notifyAppointment("customer.booking.expired", candidate.id);
    if (result.status === "SENT") sent += 1;
    else if (result.status === "FAILED") errors.push(`expiry email: ${result.error}`);
  }
  return sent;
}

/**
 * 24-hour and 2-hour reminders (cahier des charges section 16). The window is
 * generous on purpose: a run that is a few minutes late must not skip anyone,
 * and the dedupe key stops duplicates.
 */
async function sendReminders(now: Date, errors: string[]): Promise<number> {
  const windows: Array<{ label: string; hours: number; slackMinutes: number }> = [
    { label: "24h", hours: 24, slackMinutes: 60 },
    { label: "2h", hours: 2, slackMinutes: 30 },
  ];

  let sent = 0;

  for (const window of windows) {
    const target = new Date(now.getTime() + window.hours * 3_600_000);
    const from = new Date(target.getTime() - window.slackMinutes * 60_000);
    const to = new Date(target.getTime() + window.slackMinutes * 60_000);

    const appointments = await prisma.appointment.findMany({
      where: {
        status: "CONFIRMED",
        startsAt: { gte: from, lte: to },
        customerEmail: { not: null },
        // Only for providers who subscribe to reminders.
        provider: featureWhere("REMINDERS"),
      },
      select: {
        id: true,
        startsAt: true,
        events: {
          where: { reason: RESCHEDULED_BY_CUSTOMER },
          select: { id: true },
          take: 1,
        },
      },
      take: 200,
    });

    for (const appointment of appointments) {
      // A moved appointment is reminded again for its new time. Unmoved ones
      // keep the original key, so reminders already sent are not repeated.
      const moved = appointment.events.length > 0;
      const result = await notifyAppointment("customer.reminder", appointment.id, {
        discriminator: moved
          ? `${window.label}@${appointment.startsAt.toISOString()}`
          : window.label,
      });
      if (result.status === "SENT") sent += 1;
      else if (result.status === "FAILED") {
        errors.push(`reminder ${window.label}: ${result.error}`);
      }
    }
  }

  return sent;
}

/**
 * The review request: a couple of hours after the appointment ended, when
 * the result is fresh but she has left the salon, and never once she has
 * already left a review. Past three days the moment has gone, so older
 * appointments are not chased. The notification log makes it once only.
 */
async function sendReviewRequests(now: Date, errors: string[]): Promise<number> {
  const from = new Date(now.getTime() - 72 * 3_600_000);
  const to = new Date(now.getTime() - 2 * 3_600_000);

  const appointments = await prisma.appointment.findMany({
    where: {
      status: "COMPLETED",
      serviceEndsAt: { gte: from, lte: to },
      customerEmail: { not: null },
      review: null,
      notifications: { none: { template: "customer.review.request" } },
    },
    select: { id: true },
    take: 200,
  });

  let sent = 0;
  for (const appointment of appointments) {
    const result = await notifyAppointment("customer.review.request", appointment.id);
    if (result.status === "SENT") sent += 1;
    else if (result.status === "FAILED") errors.push(`review request: ${result.error}`);
  }
  return sent;
}

async function syncCalendars(errors: string[]): Promise<number> {
  const connections = await prisma.calendarConnection.findMany({
    where: { syncEnabled: true },
    select: { providerId: true },
    take: 200,
  });

  let synced = 0;
  for (const connection of connections) {
    const result = await syncBusyPeriods(connection.providerId);
    if (result.ok) synced += 1;
    else if (result.reason && !result.reason.includes("disabled")) {
      errors.push(`calendar ${connection.providerId}: ${result.reason}`);
    }
  }
  return synced;
}
