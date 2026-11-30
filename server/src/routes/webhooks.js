import crypto from "node:crypto";
import express from "express";
import config from "../config.js";
import Campaign from "../models/Campaign.js";
import Mailbox from "../models/Mailbox.js";
import Prospect from "../models/Prospect.js";
import Reply from "../models/Reply.js";
import SendJob from "../models/SendJob.js";
import {
  classifyReply,
  stripHtmlToText,
  stripQuotedText,
} from "../services/classifier.js";
import { completeCampaignIfDone } from "../services/campaignLifecycle.js";
import { getNylasMessage } from "../services/nylas.js";

const SUPPORTED_EVENT_TYPES = new Set([
  "message.created",
  "message.created.truncated",
]);
const BOUNCE_SENDER_LOCAL_PARTS = new Set(["mailer-daemon", "postmaster"]);
const BOUNCE_SUBJECT_REGEX =
  /delivery status notification|undeliverable|mail delivery failed/i;
const BOUNCE_DSN_BODY_REGEX =
  /diagnostic-code:|final-recipient:|action:\s*failed|status:\s*5\.\d+\.\d+|address not found|user unknown|mailbox unavailable|550\s/i;
const EMAIL_EXTRACT_REGEX = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

function getHeaderValue(headers, targetName) {
  const lowerTarget = targetName.toLowerCase();
  if (Array.isArray(headers)) {
    const found = headers.find(
      (h) =>
        h && typeof h.name === "string" && h.name.toLowerCase() === lowerTarget,
    );
    return found && typeof found.value === "string" ? found.value : "";
  }
  if (headers && typeof headers === "object") {
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === lowerTarget && typeof val === "string") {
        return val;
      }
    }
  }
  return "";
}

export function isBounceMessage({ fromEmail, subject, body, headers }) {
  const localPart = String(fromEmail || "")
    .split("@")[0]
    .toLowerCase();
  if (BOUNCE_SENDER_LOCAL_PARTS.has(localPart)) {
    return true;
  }

  if (typeof subject === "string" && BOUNCE_SUBJECT_REGEX.test(subject)) {
    return true;
  }

  const autoSubmitted = getHeaderValue(headers, "auto-submitted")
    .trim()
    .toLowerCase();
  const isAutoHeader =
    autoSubmitted === "auto-replied" || autoSubmitted === "auto-generated";
  if (isAutoHeader) {
    const contentType = getHeaderValue(headers, "content-type").toLowerCase();
    if (
      contentType.includes("delivery-status") ||
      BOUNCE_DSN_BODY_REGEX.test(body || "")
    ) {
      return true;
    }
  }

  return false;
}

function extractCandidateEmails(text, excludeSet) {
  const matches = String(text || "").match(EMAIL_EXTRACT_REGEX) || [];
  const seen = new Set();
  for (const raw of matches) {
    const lower = raw.toLowerCase();
    if (!excludeSet.has(lower)) {
      seen.add(lower);
    }
  }
  return [...seen];
}

function logWebhookEvent(event, extra = {}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      event,
      ...extra,
    }),
  );
}

export function verifyNylasSignature(
  rawBody,
  signature,
  secret = config.nylasWebhookSecret,
) {
  if (!secret || !Buffer.isBuffer(rawBody) || typeof signature !== "string") {
    return false;
  }

  const trimmedSig = signature.trim();
  if (!/^[0-9a-f]{64}$/i.test(trimmedSig)) {
    return false;
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const sigBuf = Buffer.from(trimmedSig, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  return (
    sigBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(sigBuf, expectedBuf)
  );
}

export async function processNylasMessageEvent(
  event,
  { fetchMessage = getNylasMessage, classify = classifyReply } = {},
) {
  const eventType = event?.type;
  if (!SUPPORTED_EVENT_TYPES.has(eventType)) {
    logWebhookEvent("webhook_ignored", {
      reason: "unsupported_event_type",
      eventType,
    });
    return { outcome: "ignored_event_type" };
  }

  const rawObj = event?.data?.object ?? event?.data?.object_data ?? {};
  const grantId = rawObj?.grant_id || event?.data?.grant_id;
  const messageId = rawObj?.id;

  if (!grantId || !messageId) {
    logWebhookEvent("webhook_ignored", { reason: "missing_ids" });
    return { outcome: "ignored_missing_ids" };
  }

  const mailbox = await Mailbox.findOne({ grantId }).lean();
  if (!mailbox) {
    logWebhookEvent("webhook_ignored", { reason: "unknown_grant", grantId });
    return { outcome: "ignored_unknown_grant" };
  }

  let message = rawObj;
  const needsFullFetch =
    eventType === "message.created.truncated" ||
    (!rawObj.body && !rawObj.snippet);

  if (needsFullFetch) {
    try {
      const fullMessage = await fetchMessage({ grantId, messageId });
      if (fullMessage && typeof fullMessage === "object") {
        message = { ...rawObj, ...fullMessage };
      }
    } catch (err) {
      logWebhookEvent("webhook_message_fetch_failed", {
        mailboxId: String(mailbox._id),
        providerMessageId: messageId,
        error: err.message,
      });
    }
  }

  const fromEmail = String(message?.from?.[0]?.email || "")
    .trim()
    .toLowerCase();

  if (!fromEmail || fromEmail === mailbox.email.toLowerCase()) {
    logWebhookEvent("webhook_ignored", {
      reason: "own_mailbox_or_missing_sender",
      mailboxId: String(mailbox._id),
      providerMessageId: messageId,
    });
    return { outcome: "ignored_own_mailbox" };
  }

  const mailboxCampaigns = await Campaign.find(
    { mailboxId: mailbox._id },
    "_id",
  ).lean();
  const campaignIds = mailboxCampaigns.map((c) => c._id);

  if (campaignIds.length === 0) {
    logWebhookEvent("webhook_ignored", {
      reason: "no_mailbox_campaigns",
      mailboxId: String(mailbox._id),
      providerMessageId: messageId,
    });
    return { outcome: "ignored_unrelated" };
  }

  const threadId =
    typeof message?.thread_id === "string" ? message.thread_id.trim() : "";
  const subject = typeof message?.subject === "string" ? message.subject : "";
  const rawPlainBody = stripHtmlToText(message?.body || message?.snippet || "");
  const cleanedBody = stripQuotedText(rawPlainBody);
  const bounce = isBounceMessage({
    fromEmail,
    subject,
    body: rawPlainBody,
    headers: message?.headers,
  });

  let prospect = null;

  if (threadId) {
    prospect = await Prospect.findOne({
      campaignId: { $in: campaignIds },
      threadId,
    }).lean();
  }

  if (!prospect) {
    prospect = await Prospect.findOne({
      campaignId: { $in: campaignIds },
      email: fromEmail,
    })
      .sort({ createdAt: -1 })
      .lean();
  }

  if (!prospect && bounce) {
    const candidates = extractCandidateEmails(
      rawPlainBody,
      new Set([fromEmail, mailbox.email.toLowerCase()]),
    );
    if (candidates.length > 0) {
      prospect = await Prospect.findOne({
        campaignId: { $in: campaignIds },
        email: { $in: candidates },
      })
        .sort({ createdAt: -1 })
        .lean();
    }
  }

  if (!prospect) {
    logWebhookEvent("webhook_ignored", {
      reason: "unrelated_sender",
      mailboxId: String(mailbox._id),
      providerMessageId: messageId,
    });
    return { outcome: "ignored_unrelated" };
  }

  if (bounce) {
    const bounceReason = (subject || "delivery_failure").slice(0, 300);
    const updatedProspect = await Prospect.findOneAndUpdate(
      { _id: prospect._id, status: "active" },
      { $set: { status: "failed", bounceReason } },
      { new: true },
    );

    if (!updatedProspect) {
      logWebhookEvent("webhook_duplicate_ignored", {
        mailboxId: String(mailbox._id),
        prospectId: String(prospect._id),
        providerMessageId: messageId,
      });
      return { outcome: "duplicate" };
    }

    const cancelResult = await SendJob.updateMany(
      { prospectId: prospect._id, status: "queued" },
      { $set: { status: "cancelled", lastError: "cancelled: bounced" } },
    );

    await completeCampaignIfDone(prospect.campaignId);

    logWebhookEvent("bounce_detected", {
      campaignId: String(prospect.campaignId),
      prospectId: String(prospect._id),
      mailboxId: String(mailbox._id),
      providerMessageId: messageId,
      cancelledJobs: cancelResult.modifiedCount ?? 0,
      bounceReason,
    });

    return {
      outcome: "bounce_detected",
      prospectId: String(prospect._id),
    };
  }

  const receivedAt =
    typeof message?.date === "number" && Number.isFinite(message.date)
      ? new Date(message.date * 1000)
      : new Date();

  let reply;
  try {
    reply = await Reply.create({
      campaignId: prospect.campaignId,
      prospectId: prospect._id,
      mailboxId: mailbox._id,
      providerMessageId: messageId,
      providerThreadId: threadId || null,
      fromEmail,
      subject,
      body: cleanedBody,
      rawBody: rawPlainBody,
      receivedAt,
      classification: "OTHER",
    });
  } catch (err) {
    if (err?.code === 11000) {
      logWebhookEvent("webhook_duplicate_ignored", {
        mailboxId: String(mailbox._id),
        prospectId: String(prospect._id),
        providerMessageId: messageId,
      });
      return { outcome: "duplicate" };
    }
    throw err;
  }

  await Prospect.updateOne(
    { _id: prospect._id, status: "active" },
    { $set: { status: "replied", repliedAt: receivedAt } },
  );

  // Only queued jobs are cancelled here. Any job already in 'processing' is covered
  // by the worker's pre-send eligibility recheck and its post-send conditional
  // updates (matched on status: 'active'), which avoid overwriting 'replied' or
  // scheduling follow-up steps.
  const cancelResult = await SendJob.updateMany(
    { prospectId: prospect._id, status: "queued" },
    { $set: { status: "cancelled", lastError: "cancelled: prospect replied" } },
  );

  await completeCampaignIfDone(prospect.campaignId);

  let classification = "OTHER";
  try {
    classification = await classify({ subject, body: cleanedBody });
    await Reply.updateOne({ _id: reply._id }, { $set: { classification } });
  } catch (err) {
    const classificationError = String(
      err?.message || "classification_failed",
    ).slice(0, 300);
    await Reply.updateOne(
      { _id: reply._id },
      { $set: { classification: "OTHER", classificationError } },
    );
  }

  logWebhookEvent("webhook_reply_processed", {
    replyId: String(reply._id),
    campaignId: String(prospect.campaignId),
    prospectId: String(prospect._id),
    mailboxId: String(mailbox._id),
    providerMessageId: messageId,
    cancelledJobs: cancelResult.modifiedCount ?? 0,
    classification,
  });

  return {
    outcome: "processed",
    replyId: String(reply._id),
    classification,
  };
}

export function createWebhooksRouter(deps = {}) {
  const router = express.Router();

  router.get("/nylas", (req, res) => {
    const challenge = req.query.challenge;
    if (typeof challenge !== "string" || !challenge) {
      return res.status(400).type("text/plain").send("Missing challenge");
    }
    return res.status(200).type("text/plain").send(challenge);
  });

  router.post("/nylas", async (req, res) => {
    if (config.webhookDebug) {
      const rawObj = req.body?.data?.object ?? req.body?.data?.object_data;
      const sigHeader = req.headers["x-nylas-signature"]
        ? "x-nylas-signature"
        : null;
      logWebhookEvent("webhook_debug_shape", {
        type: req.body?.type ?? null,
        topLevelKeys:
          req.body && typeof req.body === "object" ? Object.keys(req.body) : [],
        dataObjectKeys:
          rawObj && typeof rawObj === "object" ? Object.keys(rawObj) : [],
        signatureHeaderPresent: sigHeader,
      });
    }

    if (!config.nylasWebhookSecret) {
      return res
        .status(500)
        .json({ error: "Webhook secret is not configured" });
    }

    const signature = req.headers["x-nylas-signature"];
    if (
      !verifyNylasSignature(req.rawBody, signature, config.nylasWebhookSecret)
    ) {
      logWebhookEvent("webhook_signature_invalid");
      return res.status(401).json({ error: "Invalid webhook signature" });
    }

    try {
      const result = await processNylasMessageEvent(req.body, deps);
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      logWebhookEvent("webhook_processing_error", { error: err.message });
      return res.status(500).json({ error: "Webhook processing failed" });
    }
  });

  return router;
}

export default createWebhooksRouter();
