import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import config, { warnMissingOrPlaceholderConfig } from './config.js';
import Campaign from './models/Campaign.js';
import DailyQuota from './models/DailyQuota.js';
import Mailbox from './models/Mailbox.js';
import Prospect from './models/Prospect.js';
import SendJob from './models/SendJob.js';
import { completeCampaignIfDone } from './services/campaignLifecycle.js';
import { sendNylasMessage } from './services/nylas.js';
import { renderTemplate } from './utils/template.js';

const BASE_BACKOFF_MS = 30_000;
const STALE_LOCK_ERROR = 'needs_review: worker crashed after send started';

function logEvent(event, { jobId = null, simulated = config.dryRun, ...extra } = {}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      event,
      jobId: jobId ? String(jobId) : null,
      simulated: Boolean(simulated),
      ...extra,
    })
  );
}

export function getUtcDateKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function getNextUtcMidnight(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
}

export function calculateBackoffMs(attempts) {
  const normalized = Math.max(1, Number(attempts) || 1);
  return BASE_BACKOFF_MS * 2 ** (normalized - 1);
}

export async function claimNextJob(workerId, now = new Date()) {
  return SendJob.findOneAndUpdate(
    { status: 'queued', dueAt: { $lte: now } },
    { $set: { status: 'processing', lockedAt: now, lockedBy: workerId } },
    { sort: { dueAt: 1 }, new: true }
  );
}

export async function recoverStaleLocks(
  staleLockMs = config.staleLockMs,
  now = new Date()
) {
  const cutoff = new Date(now.getTime() - staleLockMs);
  const staleJobs = await SendJob.find(
    { status: 'processing', lockedAt: { $lt: cutoff } },
    '_id sendStartedAt simulated'
  ).lean();

  let requeued = 0;
  let failedNeedsReview = 0;

  for (const stale of staleJobs) {
    if (!stale.sendStartedAt) {
      const res = await SendJob.findOneAndUpdate(
        { _id: stale._id, status: 'processing', lockedAt: { $lt: cutoff }, sendStartedAt: null },
        { $set: { status: 'queued', lockedAt: null, lockedBy: null } },
        { new: true }
      );
      if (res) {
        requeued += 1;
        logEvent('stale_lock_requeued', { jobId: stale._id, simulated: stale.simulated });
      }
      continue;
    }

    const res = await SendJob.findOneAndUpdate(
      {
        _id: stale._id,
        status: 'processing',
        lockedAt: { $lt: cutoff },
        sendStartedAt: { $ne: null },
      },
      {
        $set: {
          status: 'failed',
          lastError: STALE_LOCK_ERROR,
          lockedAt: null,
          lockedBy: null,
        },
      },
      { new: true }
    );
    if (res) {
      failedNeedsReview += 1;
      logEvent('stale_lock_needs_review', {
        jobId: stale._id,
        simulated: stale.simulated,
        reason: STALE_LOCK_ERROR,
      });
    }
  }

  return { requeued, failedNeedsReview };
}

export async function reserveDailyQuota({
  mailboxId,
  limit,
  simulated = false,
  now = new Date(),
}) {
  const dateKey = getUtcDateKey(now);
  if (!limit || limit <= 0) {
    return { reserved: false, dateKey };
  }

  try {
    const quota = await DailyQuota.findOneAndUpdate(
      { mailboxId, dateKey, simulated: Boolean(simulated), count: { $lt: limit } },
      { $inc: { count: 1 } },
      { upsert: true, new: true }
    );
    return { reserved: true, dateKey, count: quota.count };
  } catch (err) {
    if (err?.code === 11000) {
      return { reserved: false, dateKey };
    }
    throw err;
  }
}

function getIneligibilityReason({ prospect, campaign, mailbox, stepIndex }) {
  if (!prospect || prospect.status !== 'active') {
    return prospect ? `prospect_status_${prospect.status}` : 'prospect_not_found';
  }
  if (!campaign || campaign.status !== 'active') {
    return campaign ? `campaign_status_${campaign.status}` : 'campaign_not_found';
  }
  if (!mailbox || mailbox.status !== 'connected') {
    return mailbox ? `mailbox_status_${mailbox.status}` : 'mailbox_not_found';
  }
  if (!Array.isArray(campaign.steps) || !campaign.steps[stepIndex]) {
    return 'step_not_found';
  }
  return null;
}

async function handleSendSuccess({ job, prospect, campaign, result, sentAt }) {
  const simulated = Boolean(result?.simulated);
  await SendJob.updateOne(
    { _id: job._id },
    {
      $set: {
        status: 'sent',
        providerMessageId: result?.messageId ?? null,
        providerThreadId: result?.threadId ?? null,
        sentAt,
        simulated,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    }
  );

  const prospectSet = {
    currentStep: job.stepIndex + 1,
    lastSentAt: sentAt,
  };
  if (result?.messageId) {
    prospectSet.lastMessageId = result.messageId;
  }
  if (!prospect.threadId && result?.threadId) {
    prospectSet.threadId = result.threadId;
  }

  const nextStep = campaign.steps[job.stepIndex + 1];
  if (!nextStep) {
    await Prospect.updateOne(
      { _id: prospect._id, status: 'active' },
      { $set: { ...prospectSet, status: 'completed' } }
    );
    logEvent('job_sent', {
      jobId: job._id,
      simulated,
      stepIndex: job.stepIndex,
      completed: true,
      providerMessageId: result?.messageId ?? null,
    });
    return;
  }

  const prospectUpdate = await Prospect.updateOne(
    { _id: prospect._id, status: 'active' },
    { $set: prospectSet }
  );

  if (prospectUpdate.matchedCount > 0) {
    const nextDueAt = new Date(sentAt.getTime() + nextStep.delayMinutes * 60 * 1000);
    try {
      await SendJob.create({
        campaignId: campaign._id,
        prospectId: prospect._id,
        mailboxId: campaign.mailboxId,
        stepIndex: job.stepIndex + 1,
        status: 'queued',
        dueAt: nextDueAt,
      });
      logEvent('next_step_scheduled', {
        jobId: job._id,
        simulated,
        nextStepIndex: job.stepIndex + 1,
        dueAt: nextDueAt.toISOString(),
      });
    } catch (err) {
      if (err?.code !== 11000) {
        throw err;
      }
    }
  }

  logEvent('job_sent', {
    jobId: job._id,
    simulated,
    stepIndex: job.stepIndex,
    providerMessageId: result?.messageId ?? null,
  });
}

async function handleSendFailure({ job, prospectId, attempts, err, now }) {
  const lastError = String(err?.reason || err?.message || 'send_failed').slice(0, 300);
  const canRetry = Boolean(err?.retryable) && attempts < config.maxSendAttempts;

  if (canRetry) {
    const dueAt = new Date(now.getTime() + calculateBackoffMs(attempts));
    await SendJob.updateOne(
      { _id: job._id },
      {
        $set: {
          status: 'queued',
          dueAt,
          lastError,
          lockedAt: null,
          lockedBy: null,
          sendStartedAt: null,
        },
      }
    );
    logEvent('job_retry_scheduled', {
      jobId: job._id,
      simulated: config.dryRun,
      attempts,
      dueAt: dueAt.toISOString(),
      reason: lastError,
    });
    return;
  }

  await SendJob.updateOne(
    { _id: job._id },
    { $set: { status: 'failed', lastError, lockedAt: null, lockedBy: null } }
  );
  await Prospect.updateOne(
    { _id: prospectId, status: 'active' },
    { $set: { status: 'failed' } }
  );
  logEvent('job_failed', {
    jobId: job._id,
    simulated: config.dryRun,
    attempts,
    retryable: Boolean(err?.retryable),
    reason: lastError,
  });
}

export async function processJob(
  job,
  { sendMessage = sendNylasMessage, now = new Date() } = {}
) {
  const [prospect, campaign, mailbox] = await Promise.all([
    Prospect.findById(job.prospectId).lean(),
    Campaign.findById(job.campaignId).lean(),
    Mailbox.findById(job.mailboxId).lean(),
  ]);

  const cancelReason = getIneligibilityReason({
    prospect,
    campaign,
    mailbox,
    stepIndex: job.stepIndex,
  });
  if (cancelReason) {
    await SendJob.updateOne(
      { _id: job._id },
      { $set: { status: 'cancelled', lastError: cancelReason, lockedAt: null, lockedBy: null } }
    );
    if (prospect) {
      await Prospect.updateOne(
        { _id: prospect._id, status: 'active' },
        { $set: { status: 'failed', failureReason: cancelReason } }
      );
    }
    if (job.campaignId) {
      await completeCampaignIfDone(job.campaignId);
    }
    logEvent('job_cancelled', {
      jobId: job._id,
      simulated: config.dryRun,
      reason: cancelReason,
    });
    return { outcome: 'cancelled', reason: cancelReason };
  }

  const simulated = Boolean(config.dryRun);
  const limit = mailbox.dailyLimit ?? config.dailySendLimit;
  const quota = await reserveDailyQuota({
    mailboxId: mailbox._id,
    limit,
    simulated,
    now,
  });

  if (!quota.reserved) {
    const nextMidnight = getNextUtcMidnight(now);
    await SendJob.updateOne(
      { _id: job._id },
      { $set: { status: 'queued', dueAt: nextMidnight, lockedAt: null, lockedBy: null } }
    );
    logEvent('quota_exhausted_deferred', {
      jobId: job._id,
      simulated,
      dateKey: quota.dateKey,
      dueAt: nextMidnight.toISOString(),
    });
    return { outcome: 'deferred', dueAt: nextMidnight };
  }

  const sendStartedAt = new Date();
  const startedJob = await SendJob.findOneAndUpdate(
    { _id: job._id, status: 'processing' },
    { $set: { sendStartedAt }, $inc: { attempts: 1 } },
    { new: true }
  );

  const step = campaign.steps[job.stepIndex];
  const templateVars = {
    firstName: prospect.firstName,
    lastName: prospect.lastName,
    company: prospect.company,
    title: prospect.title,
  };
  const subject = renderTemplate(step.subject, templateVars);
  const body = renderTemplate(step.body, templateVars);
  const replyToMessageId = job.stepIndex > 0 ? prospect.lastMessageId || undefined : undefined;

  try {
    const result = await sendMessage({
      grantId: mailbox.grantId,
      to: prospect.email,
      subject,
      body,
      replyToMessageId,
    });

    await handleSendSuccess({
      job: startedJob || job,
      prospect,
      campaign,
      result,
      sentAt: new Date(),
    });
    await completeCampaignIfDone(campaign._id);
    return { outcome: 'sent', simulated: Boolean(result?.simulated) };
  } catch (err) {
    await handleSendFailure({
      job: startedJob || job,
      prospectId: prospect._id,
      attempts: startedJob?.attempts ?? job.attempts + 1,
      err,
      now: new Date(),
    });
    await completeCampaignIfDone(campaign._id);
    return { outcome: 'failed', retryable: Boolean(err?.retryable) };
  }
}

export async function runPollOnce({
  workerId,
  staleLockMs = config.staleLockMs,
  shouldStop = () => false,
  sendMessage = sendNylasMessage,
} = {}) {
  await recoverStaleLocks(staleLockMs, new Date());

  let processed = 0;
  while (!shouldStop()) {
    const job = await claimNextJob(workerId, new Date());
    if (!job) {
      break;
    }
    await processJob(job, { sendMessage });
    processed += 1;
  }

  return processed;
}

async function startWorker() {
  warnMissingOrPlaceholderConfig();

  const workerId = `${os.hostname()}:${process.pid}`;
  let shuttingDown = false;
  let sleepTimer = null;
  let wakeSleep = null;

  const requestShutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logEvent('worker_shutdown_requested', { signal, workerId });
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if (wakeSleep) {
      wakeSleep();
      wakeSleep = null;
    }
  };

  process.on('SIGINT', () => requestShutdown('SIGINT'));
  process.on('SIGTERM', () => requestShutdown('SIGTERM'));

  await mongoose.connect(config.mongodbUri);
  logEvent('worker_started', { workerId, pollMs: config.workerPollMs });

  try {
    while (!shuttingDown) {
      try {
        await runPollOnce({ workerId, shouldStop: () => shuttingDown });
      } catch (err) {
        logEvent('worker_poll_error', { workerId, error: err.message });
      }

      if (shuttingDown) {
        break;
      }

      await new Promise((resolve) => {
        wakeSleep = resolve;
        sleepTimer = setTimeout(() => {
          sleepTimer = null;
          wakeSleep = null;
          resolve();
        }, config.workerPollMs);
      });
    }
  } finally {
    await mongoose.disconnect();
    logEvent('worker_stopped', { workerId });
  }
}

function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  const entry = path.resolve(process.argv[1]);
  const self = fileURLToPath(import.meta.url);
  return process.platform === 'win32'
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;
}

if (isMainModule()) {
  startWorker().catch((err) => {
    logEvent('worker_fatal', { error: err.message });
    process.exit(1);
  });
}
