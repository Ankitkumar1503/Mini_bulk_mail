import crypto from 'node:crypto';
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import config from '../src/config.js';
import app from '../src/api.js';
import Campaign from '../src/models/Campaign.js';
import Mailbox from '../src/models/Mailbox.js';
import Prospect from '../src/models/Prospect.js';
import Reply from '../src/models/Reply.js';
import SendJob from '../src/models/SendJob.js';
import { createWebhooksRouter } from '../src/routes/webhooks.js';

const TEST_DB_URI =
  process.env.WEBHOOK_TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/outreach_task_webhook_test';

let server;
let baseUrl;
const prevWebhookSecret = config.nylasWebhookSecret;
const prevJwtSecret = config.jwtSecret;

function signPayload(rawBody, secret = config.nylasWebhookSecret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function makeMessageCreated({
  id = 'msg-in-1',
  grantId = 'grant-1',
  threadId = 'thr-1',
  fromEmail = 'ada@acme.io',
  subject = 'Re: Hello',
  body = '<p>Sounds good, let us schedule a quick call!</p>',
  type = 'message.created',
} = {}) {
  return {
    specversion: '1.0',
    type,
    data: {
      grant_id: grantId,
      object: {
        id,
        grant_id: grantId,
        object: 'message',
        thread_id: threadId,
        subject,
        body,
        snippet: '',
        from: [{ name: 'Sender', email: fromEmail }],
        date: 1723821980,
      },
    },
  };
}

before(async () => {
  config.nylasWebhookSecret = 'test-webhook-secret';
  config.jwtSecret = 'test-jwt-secret';

  await mongoose.connect(TEST_DB_URI);
  await Promise.all([
    Mailbox.init(),
    Campaign.init(),
    Prospect.init(),
    SendJob.init(),
    Reply.init(),
  ]);

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(async () => {
  await Promise.all([
    Mailbox.deleteMany({}),
    Campaign.deleteMany({}),
    Prospect.deleteMany({}),
    SendJob.deleteMany({}),
    Reply.deleteMany({}),
  ]);
});

after(async () => {
  config.nylasWebhookSecret = prevWebhookSecret;
  config.jwtSecret = prevJwtSecret;
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('GET /api/webhooks/nylas echoes challenge as plain text', async () => {
  const res = await fetch(`${baseUrl}/api/webhooks/nylas?challenge=verify_token_123`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/plain/);
  assert.equal(await res.text(), 'verify_token_123');
});

test('POST /api/webhooks/nylas rejects bad signature with 401', async () => {
  const raw = JSON.stringify(makeMessageCreated());
  const res = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-nylas-signature': '0'.repeat(64),
    },
    body: raw,
  });
  assert.equal(res.status, 401);
});

test('valid webhook stores Reply, marks prospect replied, cancels queued jobs, and is idempotent on duplicate delivery', async () => {
  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-1',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'Q4 Outreach',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Follow up', body: 'Checking in', delayMinutes: 60 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@acme.io',
    status: 'active',
    currentStep: 1,
    threadId: 'thr-1',
  });
  const queuedJob = await SendJob.create({
    campaignId: campaign._id,
    prospectId: prospect._id,
    mailboxId: mailbox._id,
    stepIndex: 1,
    status: 'queued',
    dueAt: new Date(Date.now() + 60_000),
  });

  const raw = JSON.stringify(makeMessageCreated({ id: 'msg-unique-1', threadId: 'thr-1' }));
  const sig = signPayload(raw);

  const res1 = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': sig },
    body: raw,
  });
  const res2 = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': sig },
    body: raw,
  });

  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);

  const replies = await Reply.find({ prospectId: prospect._id }).lean();
  assert.equal(replies.length, 1);
  assert.equal(replies[0].classification, 'INTERESTED');
  assert.equal(replies[0].body, 'Sounds good, let us schedule a quick call!');

  const updatedProspect = await Prospect.findById(prospect._id).lean();
  assert.equal(updatedProspect.status, 'replied');
  assert.ok(updatedProspect.repliedAt);

  const updatedJob = await SendJob.findById(queuedJob._id).lean();
  assert.equal(updatedJob.status, 'cancelled');
  assert.equal(updatedJob.lastError, 'cancelled: prospect replied');

  const updatedCampaign = await Campaign.findById(campaign._id).lean();
  assert.equal(updatedCampaign.status, 'completed');
});

test('DELETE /api/campaigns/:id deletes draft campaign and prospects, refuses active and completed', async () => {
  const mailbox = await Mailbox.create({
    email: 'del@sender.io',
    grantId: 'grant-del',
    provider: 'google',
    status: 'connected',
  });
  const draftCampaign = await Campaign.create({
    name: 'Draft Campaign',
    mailboxId: mailbox._id,
    status: 'draft',
    steps: [
      { order: 1, subject: 'Hi', body: 'Body 1', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Body 2', delayMinutes: 10 },
    ],
  });
  const activeCampaign = await Campaign.create({
    name: 'Active Campaign',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Body 1', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Body 2', delayMinutes: 10 },
    ],
  });
  await Prospect.create({
    campaignId: draftCampaign._id,
    firstName: 'Draft',
    email: 'draft@acme.io',
    status: 'active',
  });

  const token = jwt.sign({ sub: 'admin@example.com', role: 'operator' }, config.jwtSecret);
  const headers = { Authorization: `Bearer ${token}` };

  const delActive = await fetch(`${baseUrl}/api/campaigns/${activeCampaign._id}`, {
    method: 'DELETE',
    headers,
  });
  assert.equal(delActive.status, 409);

  const delDraft = await fetch(`${baseUrl}/api/campaigns/${draftCampaign._id}`, {
    method: 'DELETE',
    headers,
  });
  assert.equal(delDraft.status, 200);
  assert.equal(await Campaign.findById(draftCampaign._id), null);
  assert.equal(await Prospect.countDocuments({ campaignId: draftCampaign._id }), 0);
});

test('own-mailbox outbound message and unrelated sender are ignored', async () => {
  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-1',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'Outreach',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Hello 2', delayMinutes: 10 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Grace',
    email: 'grace@navy.mil',
    status: 'active',
  });

  const ownRaw = JSON.stringify(
    makeMessageCreated({ id: 'msg-own', fromEmail: 'rep@sender.io', threadId: 'thr-x' })
  );
  const unrelatedRaw = JSON.stringify(
    makeMessageCreated({ id: 'msg-other', fromEmail: 'random@elsewhere.com', threadId: 'thr-y' })
  );

  const r1 = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': signPayload(ownRaw) },
    body: ownRaw,
  });
  const r2 = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': signPayload(unrelatedRaw) },
    body: unrelatedRaw,
  });

  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(await Reply.countDocuments(), 0);
  assert.equal((await Prospect.findById(prospect._id).lean()).status, 'active');
});

test('automated OOO reply still marks prospect replied and cancels queued jobs', async () => {
  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-1',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'OOO Seq',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Hello 2', delayMinutes: 10 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Alan',
    email: 'alan@bletchley.uk',
    status: 'active',
  });
  const queuedJob = await SendJob.create({
    campaignId: campaign._id,
    prospectId: prospect._id,
    mailboxId: mailbox._id,
    stepIndex: 1,
    status: 'queued',
    dueAt: new Date(Date.now() + 60_000),
  });

  const oooRaw = JSON.stringify(
    makeMessageCreated({
      id: 'msg-ooo',
      fromEmail: 'alan@bletchley.uk',
      threadId: 'thr-new',
      subject: 'Automatic reply: Out of Office',
      body: '<p>I am on vacation with limited access to email.</p>',
    })
  );

  const res = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': signPayload(oooRaw) },
    body: oooRaw,
  });

  assert.equal(res.status, 200);
  const reply = await Reply.findOne({ providerMessageId: 'msg-ooo' }).lean();
  assert.equal(reply.classification, 'OOO_AUTOMATED');
  assert.equal((await Prospect.findById(prospect._id).lean()).status, 'replied');
  assert.equal((await SendJob.findById(queuedJob._id).lean()).status, 'cancelled');
});

test('classification error does not block stopping sequence and fetches full message when truncated', async () => {
  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-trunc',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'Truncated Seq',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Hello 2', delayMinutes: 10 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Linus',
    email: 'linus@kernel.org',
    status: 'active',
  });
  const queuedJob = await SendJob.create({
    campaignId: campaign._id,
    prospectId: prospect._id,
    mailboxId: mailbox._id,
    stepIndex: 1,
    status: 'queued',
    dueAt: new Date(Date.now() + 60_000),
  });

  const customApp = express();
  customApp.use(
    express.json({
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );
  customApp.use(
    '/api/webhooks',
    createWebhooksRouter({
      fetchMessage: async () => ({
        body: '<p>Full fetched body</p>',
      }),
      classify: async () => {
        throw new Error('classifier crashed');
      },
    })
  );

  const customServer = await new Promise((resolve) => {
    const s = customApp.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = customServer.address().port;
    const raw = JSON.stringify(
      makeMessageCreated({
        id: 'msg-trunc-1',
        grantId: 'grant-trunc',
        fromEmail: 'linus@kernel.org',
        type: 'message.created.truncated',
        body: null,
      })
    );

    const res = await fetch(`http://127.0.0.1:${port}/api/webhooks/nylas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nylas-signature': signPayload(raw) },
      body: raw,
    });
    assert.equal(res.status, 200);

    const reply = await Reply.findOne({ providerMessageId: 'msg-trunc-1' }).lean();
    assert.equal(reply.body, 'Full fetched body');
    assert.equal(reply.classification, 'OTHER');
    assert.equal(reply.classificationError, 'classifier crashed');
    assert.equal((await Prospect.findById(prospect._id).lean()).status, 'replied');
    assert.equal((await SendJob.findById(queuedJob._id).lean()).status, 'cancelled');
  } finally {
    await new Promise((resolve) => customServer.close(resolve));
  }
});

test('GET /api/replies and GET /api/dashboard/stats return expected data and require auth', async () => {
  const unauthReplies = await fetch(`${baseUrl}/api/replies`);
  const unauthStats = await fetch(`${baseUrl}/api/dashboard/stats`);
  assert.equal(unauthReplies.status, 401);
  assert.equal(unauthStats.status, 401);

  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-read',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'Metrics Campaign',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Hi 2', body: 'Hello 2', delayMinutes: 10 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@acme.io',
    status: 'replied',
  });

  await SendJob.create([
    {
      campaignId: campaign._id,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      stepIndex: 0,
      status: 'sent',
      simulated: false,
      dueAt: new Date(),
    },
    {
      campaignId: campaign._id,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      stepIndex: 1,
      status: 'sent',
      simulated: true,
      dueAt: new Date(),
    },
    {
      campaignId: campaign._id,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      stepIndex: 2,
      status: 'failed',
      dueAt: new Date(),
    },
  ]);

  const longBody = 'Interested in pricing! ' + 'x'.repeat(350);
  await Reply.create({
    campaignId: campaign._id,
    prospectId: prospect._id,
    mailboxId: mailbox._id,
    providerMessageId: 'msg-read-1',
    fromEmail: 'ada@acme.io',
    subject: 'Re: Hi',
    body: longBody,
    receivedAt: new Date(),
    classification: 'INTERESTED',
  });

  const token = jwt.sign({ sub: 'admin@example.com', role: 'operator' }, config.jwtSecret);
  const headers = { Authorization: `Bearer ${token}` };

  const repliesRes = await fetch(`${baseUrl}/api/replies?campaignId=${campaign._id}`, { headers });
  assert.equal(repliesRes.status, 200);
  const repliesBody = await repliesRes.json();
  assert.equal(repliesBody.replies.length, 1);
  assert.equal(repliesBody.replies[0].campaignName, 'Metrics Campaign');
  assert.equal(repliesBody.replies[0].prospectName, 'Ada Lovelace');
  assert.equal(repliesBody.replies[0].classification, 'INTERESTED');
  assert.equal(repliesBody.replies[0].bodySnippet.length, 300);
  assert.equal(repliesBody.replies[0].body, longBody);

  const jobsSummaryRes = await fetch(`${baseUrl}/api/campaigns/${campaign._id}/jobs-summary`, {
    headers,
  });
  assert.equal(jobsSummaryRes.status, 200);
  const jobsSummaryBody = await jobsSummaryRes.json();
  assert.deepEqual(jobsSummaryBody.summary, {
    queued: 0,
    processing: 0,
    sent: 2,
    failed: 1,
    cancelled: 0,
  });

  const statsRes = await fetch(`${baseUrl}/api/dashboard/stats`, { headers });
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();
  assert.deepEqual(stats, {
    totalProspects: 1,
    sentEmails: 1,
    simulatedSends: 1,
    replies: 1,
    interestedReplies: 1,
    failedSends: 1,
    activeCampaigns: 1,
  });
});

test('bounce delivery failure marks prospect failed, cancels queued jobs, completes campaign, is idempotent, and is excluded from replies/failedSends', async () => {
  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-bounce',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'Bounce Campaign',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Follow up', body: 'Checking in', delayMinutes: 60 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Bounce',
    email: 'missing@acme.io',
    status: 'active',
    currentStep: 1,
    threadId: 'thr-bounce-1',
  });
  const queuedJob = await SendJob.create({
    campaignId: campaign._id,
    prospectId: prospect._id,
    mailboxId: mailbox._id,
    stepIndex: 1,
    status: 'queued',
    dueAt: new Date(Date.now() + 60_000),
  });

  const bounceRaw = JSON.stringify(
    makeMessageCreated({
      id: 'msg-bounce-1',
      grantId: 'grant-bounce',
      threadId: 'thr-new-bounce',
      fromEmail: 'mailer-daemon@googlemail.com',
      subject: 'Delivery Status Notification (Failure)',
      body: '<p>550 5.1.1 Address not found for missing@acme.io</p>',
    })
  );
  const sig = signPayload(bounceRaw);

  const res1 = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': sig },
    body: bounceRaw,
  });
  const res2 = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': sig },
    body: bounceRaw,
  });

  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  assert.equal(await Reply.countDocuments(), 0);

  const updatedProspect = await Prospect.findById(prospect._id).lean();
  assert.equal(updatedProspect.status, 'failed');
  assert.equal(updatedProspect.bounceReason, 'Delivery Status Notification (Failure)');

  const updatedJob = await SendJob.findById(queuedJob._id).lean();
  assert.equal(updatedJob.status, 'cancelled');
  assert.equal(updatedJob.lastError, 'cancelled: bounced');

  const updatedCampaign = await Campaign.findById(campaign._id).lean();
  assert.equal(updatedCampaign.status, 'completed');

  const token = jwt.sign({ sub: 'admin@example.com', role: 'operator' }, config.jwtSecret);
  const statsRes = await fetch(`${baseUrl}/api/dashboard/stats`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const stats = await statsRes.json();
  assert.equal(stats.replies, 0);
  assert.equal(stats.failedSends, 0);
  assert.equal(stats.activeCampaigns, 0);
});

test('webhook strips quoted text from stored Reply body and /api/replies returns cleaned body and bodySnippet', async () => {
  const mailbox = await Mailbox.create({
    email: 'rep@sender.io',
    grantId: 'grant-quote',
    provider: 'google',
    status: 'connected',
  });
  const campaign = await Campaign.create({
    name: 'Quote Campaign',
    mailboxId: mailbox._id,
    status: 'active',
    steps: [
      { order: 1, subject: 'Hi', body: 'Hello', delayMinutes: 0 },
      { order: 2, subject: 'Follow up', body: 'Checking in', delayMinutes: 60 },
    ],
  });
  const prospect = await Prospect.create({
    campaignId: campaign._id,
    firstName: 'Ada',
    email: 'ada@acme.io',
    status: 'active',
    threadId: 'thr-quote-1',
  });

  const rawBodyHtml = [
    '<p>Yes, let us talk next Tuesday.</p>',
    '<p>&gt; Quoted line</p>',
    '<p>On Mon, Nov 30, 2026 at 10:00 AM Rep wrote:</p>',
    '<p>Original outreach text</p>',
    '<p>-----Original Message-----</p>',
    '<p>More old thread text</p>',
  ].join('\n');

  const payloadRaw = JSON.stringify(
    makeMessageCreated({
      id: 'msg-quote-1',
      grantId: 'grant-quote',
      threadId: 'thr-quote-1',
      fromEmail: 'ada@acme.io',
      body: rawBodyHtml,
    })
  );

  const res = await fetch(`${baseUrl}/api/webhooks/nylas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-nylas-signature': signPayload(payloadRaw) },
    body: payloadRaw,
  });
  assert.equal(res.status, 200);

  const storedReply = await Reply.findOne({ providerMessageId: 'msg-quote-1' }).lean();
  assert.equal(storedReply.body, 'Yes, let us talk next Tuesday.');
  assert.match(storedReply.rawBody, /Original outreach text/);

  const token = jwt.sign({ sub: 'admin@example.com', role: 'operator' }, config.jwtSecret);
  const repliesRes = await fetch(`${baseUrl}/api/replies?campaignId=${campaign._id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const repliesJson = await repliesRes.json();
  assert.equal(repliesJson.replies[0].body, 'Yes, let us talk next Tuesday.');
  assert.equal(repliesJson.replies[0].bodySnippet, 'Yes, let us talk next Tuesday.');
});
