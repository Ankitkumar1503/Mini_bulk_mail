import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import config from '../src/config.js';
import Campaign from '../src/models/Campaign.js';
import DailyQuota from '../src/models/DailyQuota.js';
import Mailbox from '../src/models/Mailbox.js';
import Prospect from '../src/models/Prospect.js';
import SendJob from '../src/models/SendJob.js';
import {
  calculateBackoffMs,
  claimNextJob,
  getNextUtcMidnight,
  processJob,
  recoverStaleLocks,
  reserveDailyQuota,
} from '../src/worker.js';

const TEST_DB_URI =
  process.env.WORKER_TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/outreach_task_worker_test';

before(async () => {
  await mongoose.connect(TEST_DB_URI);
  await Promise.all([
    Mailbox.init(),
    Campaign.init(),
    Prospect.init(),
    SendJob.init(),
    DailyQuota.init(),
  ]);
});

beforeEach(async () => {
  await Promise.all([
    Mailbox.deleteMany({}),
    Campaign.deleteMany({}),
    Prospect.deleteMany({}),
    SendJob.deleteMany({}),
    DailyQuota.deleteMany({}),
  ]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('10 concurrent claims on one queued job yield exactly one winner', async () => {
  const now = new Date();
  const job = await SendJob.create({
    campaignId: new mongoose.Types.ObjectId(),
    prospectId: new mongoose.Types.ObjectId(),
    mailboxId: new mongoose.Types.ObjectId(),
    stepIndex: 0,
    status: 'queued',
    dueAt: new Date(now.getTime() - 1000),
  });

  const claims = await Promise.all(
    Array.from({ length: 10 }, (_, idx) => claimNextJob(`worker-${idx}`, now))
  );

  const winners = claims.filter(Boolean);
  assert.equal(winners.length, 1);
  assert.equal(String(winners[0]._id), String(job._id));
  assert.equal(winners[0].status, 'processing');
});

test('daily quota with limit 2 allows 2 reservations and refuses the 3rd, keeping simulated separate', async () => {
  const mailboxId = new mongoose.Types.ObjectId();
  const now = new Date('2026-11-30T10:00:00.000Z');

  const first = await reserveDailyQuota({ mailboxId, limit: 2, simulated: false, now });
  const second = await reserveDailyQuota({ mailboxId, limit: 2, simulated: false, now });
  const third = await reserveDailyQuota({ mailboxId, limit: 2, simulated: false, now });
  const simFirst = await reserveDailyQuota({ mailboxId, limit: 2, simulated: true, now });

  assert.equal(first.reserved, true);
  assert.equal(first.count, 1);
  assert.equal(second.reserved, true);
  assert.equal(second.count, 2);
  assert.equal(third.reserved, false);
  assert.equal(simFirst.reserved, true);
  assert.equal(simFirst.count, 1);
});

test('calculateBackoffMs uses 30s * 2^(attempts-1)', () => {
  assert.equal(calculateBackoffMs(1), 30_000);
  assert.equal(calculateBackoffMs(2), 60_000);
  assert.equal(calculateBackoffMs(3), 120_000);
});

test('recoverStaleLocks requeues jobs without sendStartedAt and marks sendStartedAt jobs failed for review', async () => {
  const now = new Date('2026-11-30T12:00:00.000Z');
  const staleTime = new Date(now.getTime() - 10 * 60 * 1000);

  const notStarted = await SendJob.create({
    campaignId: new mongoose.Types.ObjectId(),
    prospectId: new mongoose.Types.ObjectId(),
    mailboxId: new mongoose.Types.ObjectId(),
    stepIndex: 0,
    status: 'processing',
    dueAt: staleTime,
    lockedAt: staleTime,
    lockedBy: 'dead-worker',
    sendStartedAt: null,
  });

  const started = await SendJob.create({
    campaignId: new mongoose.Types.ObjectId(),
    prospectId: new mongoose.Types.ObjectId(),
    mailboxId: new mongoose.Types.ObjectId(),
    stepIndex: 0,
    status: 'processing',
    dueAt: staleTime,
    lockedAt: staleTime,
    lockedBy: 'dead-worker',
    sendStartedAt: staleTime,
  });

  const result = await recoverStaleLocks(5 * 60 * 1000, now);
  assert.deepEqual(result, { requeued: 1, failedNeedsReview: 1 });

  const reloadedNotStarted = await SendJob.findById(notStarted._id).lean();
  const reloadedStarted = await SendJob.findById(started._id).lean();

  assert.equal(reloadedNotStarted.status, 'queued');
  assert.equal(reloadedNotStarted.lockedAt, null);
  assert.equal(reloadedNotStarted.lockedBy, null);

  assert.equal(reloadedStarted.status, 'failed');
  assert.equal(reloadedStarted.lastError, 'needs_review: worker crashed after send started');
});

test('processJob sends step 1, renders templates, schedules step 2, and handles retryable vs non-retryable failures', async () => {
  const prevDryRun = config.dryRun;
  config.dryRun = false;

  try {
    const mailbox = await Mailbox.create({
      email: 'sender@acme.io',
      grantId: 'grant-1',
      provider: 'google',
      status: 'connected',
      dailyLimit: 5,
    });

    const campaign = await Campaign.create({
      name: 'Test Seq',
      mailboxId: mailbox._id,
      status: 'active',
      activatedAt: new Date(),
      steps: [
        { order: 1, subject: 'Hi {{firstName}}', body: 'About {{company}}', delayMinutes: 0 },
        { order: 2, subject: 'Re: Hi {{firstName}}', body: 'Bump for {{title}}', delayMinutes: 15 },
      ],
    });

    const prospect = await Prospect.create({
      campaignId: campaign._id,
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@acme.io',
      company: 'Analytical',
      title: 'CTO',
      status: 'active',
    });

    const job1 = await SendJob.create({
      campaignId: campaign._id,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      stepIndex: 0,
      status: 'processing',
      dueAt: new Date(),
      lockedAt: new Date(),
      lockedBy: 'test-worker',
    });

    let sentPayload = null;
    await processJob(job1, {
      sendMessage: async (args) => {
        sentPayload = args;
        return { messageId: 'msg-step1', threadId: 'thr-1' };
      },
    });

    assert.equal(sentPayload.subject, 'Hi Ada');
    assert.equal(sentPayload.body, 'About Analytical');
    assert.equal(sentPayload.replyToMessageId, undefined);

    const updatedJob1 = await SendJob.findById(job1._id).lean();
    assert.equal(updatedJob1.status, 'sent');
    assert.equal(updatedJob1.providerMessageId, 'msg-step1');
    assert.equal(updatedJob1.providerThreadId, 'thr-1');

    const updatedProspect = await Prospect.findById(prospect._id).lean();
    assert.equal(updatedProspect.currentStep, 1);
    assert.equal(updatedProspect.lastMessageId, 'msg-step1');
    assert.equal(updatedProspect.threadId, 'thr-1');

    const step2Job = await SendJob.findOne({ prospectId: prospect._id, stepIndex: 1 }).lean();
    assert.ok(step2Job);
    assert.equal(step2Job.status, 'queued');

    // Non-retryable 4xx failure on step 2 fails job and prospect immediately
    const claimedStep2 = await claimNextJob('test-worker', new Date(step2Job.dueAt.getTime() + 1000));
    await processJob(claimedStep2, {
      sendMessage: async (args) => {
        assert.equal(args.replyToMessageId, 'msg-step1');
        const err = new Error('Invalid recipient');
        err.status = 400;
        err.retryable = false;
        err.reason = 'invalid_recipient';
        throw err;
      },
    });

    const failedJob2 = await SendJob.findById(step2Job._id).lean();
    const failedProspect = await Prospect.findById(prospect._id).lean();
    assert.equal(failedJob2.status, 'failed');
    assert.equal(failedJob2.lastError, 'invalid_recipient');
    assert.equal(failedProspect.status, 'failed');
    assert.equal((await Campaign.findById(campaign._id).lean()).status, 'completed');
  } finally {
    config.dryRun = prevDryRun;
  }
});

test('campaign completes only when no active prospects and no queued/processing jobs remain', async () => {
  const prevDryRun = config.dryRun;
  config.dryRun = false;

  try {
    const mailbox = await Mailbox.create({
      email: 'done@acme.io',
      grantId: 'grant-done',
      provider: 'google',
      status: 'connected',
      dailyLimit: 10,
    });
    const campaign = await Campaign.create({
      name: 'Complete Test',
      mailboxId: mailbox._id,
      status: 'active',
      activatedAt: new Date(),
      steps: [
        { order: 1, subject: 'Hi', body: 'Step 1', delayMinutes: 0 },
        { order: 2, subject: 'Hi 2', body: 'Step 2', delayMinutes: 0 },
      ],
    });

    const p1 = await Prospect.create({
      campaignId: campaign._id,
      firstName: 'Ada',
      email: 'ada@acme.io',
      status: 'active',
      currentStep: 1,
      lastMessageId: 'm1',
    });
    const p2 = await Prospect.create({
      campaignId: campaign._id,
      firstName: 'Grace',
      email: 'grace@navy.mil',
      status: 'active',
      currentStep: 1,
      lastMessageId: 'm2',
    });

    const j1 = await SendJob.create({
      campaignId: campaign._id,
      prospectId: p1._id,
      mailboxId: mailbox._id,
      stepIndex: 1,
      status: 'processing',
      dueAt: new Date(),
      lockedAt: new Date(),
      lockedBy: 'w1',
    });
    const j2 = await SendJob.create({
      campaignId: campaign._id,
      prospectId: p2._id,
      mailboxId: mailbox._id,
      stepIndex: 1,
      status: 'queued',
      dueAt: new Date(),
    });

    await processJob(j1, {
      sendMessage: async () => ({ messageId: 'm1-s2', threadId: 't1' }),
    });

    // p2 is still active and j2 is queued -> campaign must stay active
    assert.equal((await Prospect.findById(p1._id).lean()).status, 'completed');
    assert.equal((await Campaign.findById(campaign._id).lean()).status, 'active');

    const claimedJ2 = await claimNextJob('w1', new Date(Date.now() + 1000));
    await processJob(claimedJ2, {
      sendMessage: async () => ({ messageId: 'm2-s2', threadId: 't2' }),
    });

    assert.equal((await Prospect.findById(p2._id).lean()).status, 'completed');
    assert.equal((await Campaign.findById(campaign._id).lean()).status, 'completed');
  } finally {
    config.dryRun = prevDryRun;
  }
});

test('processJob defers job to next UTC midnight without consuming an attempt when quota is exhausted', async () => {
  const prevDryRun = config.dryRun;
  config.dryRun = false;

  try {
    const now = new Date('2026-11-30T15:00:00.000Z');
    const mailbox = await Mailbox.create({
      email: 'cap@acme.io',
      grantId: 'grant-cap',
      provider: 'google',
      status: 'connected',
      dailyLimit: 1,
    });
    await DailyQuota.create({
      mailboxId: mailbox._id,
      dateKey: '2026-11-30',
      simulated: false,
      count: 1,
    });

    const campaign = await Campaign.create({
      name: 'Quota Seq',
      mailboxId: mailbox._id,
      status: 'active',
      activatedAt: now,
      steps: [
        { order: 1, subject: 'Hi', body: 'Body', delayMinutes: 0 },
        { order: 2, subject: 'Re: Hi', body: 'Body 2', delayMinutes: 10 },
      ],
    });
    const prospect = await Prospect.create({
      campaignId: campaign._id,
      firstName: 'Grace',
      email: 'grace@navy.mil',
      status: 'active',
    });
    const job = await SendJob.create({
      campaignId: campaign._id,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      stepIndex: 0,
      status: 'processing',
      dueAt: now,
      lockedAt: now,
      lockedBy: 'test-worker',
    });

    await processJob(job, {
      now,
      sendMessage: async () => {
        throw new Error('should not send when quota exhausted');
      },
    });

    const reloaded = await SendJob.findById(job._id).lean();
    assert.equal(reloaded.status, 'queued');
    assert.equal(reloaded.attempts, 0);
    assert.equal(reloaded.dueAt.toISOString(), getNextUtcMidnight(now).toISOString());
  } finally {
    config.dryRun = prevDryRun;
  }
});

test('processJob requeues retryable failure with backoff and fails terminally at maxSendAttempts', async () => {
  const prevDryRun = config.dryRun;
  const prevMax = config.maxSendAttempts;
  config.dryRun = false;
  config.maxSendAttempts = 2;

  try {
    const mailbox = await Mailbox.create({
      email: 'retry@acme.io',
      grantId: 'grant-retry',
      provider: 'google',
      status: 'connected',
      dailyLimit: 10,
    });
    const campaign = await Campaign.create({
      name: 'Retry Seq',
      mailboxId: mailbox._id,
      status: 'active',
      activatedAt: new Date(),
      steps: [
        { order: 1, subject: 'Hi', body: 'Body', delayMinutes: 0 },
        { order: 2, subject: 'Re: Hi', body: 'Body 2', delayMinutes: 10 },
      ],
    });
    const prospect = await Prospect.create({
      campaignId: campaign._id,
      firstName: 'Alan',
      email: 'alan@bletchley.uk',
      status: 'active',
    });
    const job = await SendJob.create({
      campaignId: campaign._id,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      stepIndex: 0,
      status: 'processing',
      dueAt: new Date(),
      lockedAt: new Date(),
      lockedBy: 'test-worker',
    });

    const retryableSend = async () => {
      const err = new Error('Rate limited');
      err.status = 429;
      err.retryable = true;
      err.reason = 'rate_limited';
      throw err;
    };

    // Attempt 1 -> requeued with 30s backoff
    await processJob(job, { sendMessage: retryableSend });
    const afterAttempt1 = await SendJob.findById(job._id).lean();
    assert.equal(afterAttempt1.status, 'queued');
    assert.equal(afterAttempt1.attempts, 1);
    assert.equal(afterAttempt1.sendStartedAt, null);
    assert.equal(afterAttempt1.lastError, 'rate_limited');
    assert.equal((await Prospect.findById(prospect._id).lean()).status, 'active');

    // Attempt 2 (= maxSendAttempts) -> terminal failure
    const claimedAgain = await claimNextJob('test-worker', new Date(afterAttempt1.dueAt.getTime() + 1000));
    await processJob(claimedAgain, { sendMessage: retryableSend });
    const afterAttempt2 = await SendJob.findById(job._id).lean();
    assert.equal(afterAttempt2.status, 'failed');
    assert.equal(afterAttempt2.attempts, 2);
    assert.equal((await Prospect.findById(prospect._id).lean()).status, 'failed');
  } finally {
    config.dryRun = prevDryRun;
    config.maxSendAttempts = prevMax;
  }
});

test('processJob marks active prospect failed with failureReason and completes campaign when mailbox is disconnected', async () => {
  const mailbox = await Mailbox.create({
    email: 'disc@acme.io',
    grantId: 'grant-disc',
    provider: 'google',
    status: 'disconnected',
  });
  const campaign = await Campaign.create({
    name: 'Disconnected Mailbox Seq',
    mailboxId: mailbox._id,
    status: 'active',
    activatedAt: new Date(),
    steps: [
      { order: 1, subject: 'Hi', body: 'Body', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Body 2', delayMinutes: 10 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Ada',
    email: 'ada@acme.io',
    status: 'active',
  });
  const job = await SendJob.create({
    campaignId: campaign._id,
    prospectId: prospect._id,
    mailboxId: mailbox._id,
    stepIndex: 0,
    status: 'processing',
    dueAt: new Date(),
    lockedAt: new Date(),
    lockedBy: 'test-worker',
  });

  const outcome = await processJob(job, {
    sendMessage: async () => {
      throw new Error('should not send for disconnected mailbox');
    },
  });

  assert.deepEqual(outcome, { outcome: 'cancelled', reason: 'mailbox_status_disconnected' });

  const updatedJob = await SendJob.findById(job._id).lean();
  assert.equal(updatedJob.status, 'cancelled');
  assert.equal(updatedJob.lastError, 'mailbox_status_disconnected');

  const updatedProspect = await Prospect.findById(prospect._id).lean();
  assert.equal(updatedProspect.status, 'failed');
  assert.equal(updatedProspect.failureReason, 'mailbox_status_disconnected');

  const updatedCampaign = await Campaign.findById(campaign._id).lean();
  assert.equal(updatedCampaign.status, 'completed');
});
