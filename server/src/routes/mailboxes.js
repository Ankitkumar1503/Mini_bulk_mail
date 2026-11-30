import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import config from '../config.js';
import Mailbox from '../models/Mailbox.js';
import {
  buildNylasAuthUrl,
  exchangeNylasCode,
  getNylasGrant,
  revokeNylasGrant,
  sendNylasMessage,
} from '../services/nylas.js';

const OAUTH_STATE_PURPOSE = 'nylas_oauth';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function buildMailboxesRedirect(params) {
  const frontendBase = config.frontendUrl.replace(/\/$/, '');
  const url = new URL(`${frontendBase}/mailboxes`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export const publicMailboxesRouter = express.Router();

publicMailboxesRouter.get('/nylas/callback', async (req, res) => {
  if (!config.frontendUrl) {
    return res.status(500).json({ error: 'FRONTEND_URL is not configured' });
  }

  const { code, state, error: oauthError, error_description: errorDescription } = req.query;

  if (typeof oauthError === 'string' && oauthError) {
    const message =
      typeof errorDescription === 'string' && errorDescription
        ? errorDescription
        : oauthError;
    return res.redirect(buildMailboxesRedirect({ error: message }));
  }

  if (typeof code !== 'string' || !code || typeof state !== 'string' || !state) {
    return res.redirect(buildMailboxesRedirect({ error: 'missing_code_or_state' }));
  }

  if (!config.jwtSecret) {
    return res.redirect(buildMailboxesRedirect({ error: 'auth_not_configured' }));
  }

  try {
    const payload = jwt.verify(state, config.jwtSecret, { algorithms: ['HS256'] });
    if (!payload || typeof payload !== 'object' || payload.purpose !== OAUTH_STATE_PURPOSE) {
      return res.redirect(buildMailboxesRedirect({ error: 'invalid_state' }));
    }
  } catch {
    return res.redirect(buildMailboxesRedirect({ error: 'invalid_state' }));
  }

  try {
    const tokenResult = await exchangeNylasCode(code);
    let email = tokenResult.email;
    let provider = tokenResult.provider;

    if (!email || !provider) {
      const grant = await getNylasGrant(tokenResult.grantId);
      email = email || grant.email;
      provider = provider || grant.provider;
    }

    if (!email) {
      return res.redirect(buildMailboxesRedirect({ error: 'missing_mailbox_email' }));
    }

    const normalizedEmail = email.trim().toLowerCase();

    await Mailbox.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $set: {
          email: normalizedEmail,
          grantId: tokenResult.grantId,
          provider: provider || 'unknown',
          status: 'connected',
          connectedAt: new Date(),
        },
        $setOnInsert: {
          dailyLimit: config.dailySendLimit,
        },
      },
      { upsert: true, new: true, runValidators: true }
    );

    return res.redirect(buildMailboxesRedirect({ connected: '1' }));
  } catch (err) {
    console.error('Nylas OAuth callback failed:', err.message);
    return res.redirect(buildMailboxesRedirect({ error: 'oauth_callback_failed' }));
  }
});

export const protectedMailboxesRouter = express.Router();

protectedMailboxesRouter.get('/nylas/auth-url', (req, res) => {
  if (!config.jwtSecret || !config.nylasClientId || !config.nylasRedirectUri) {
    return res.status(500).json({ error: 'Nylas OAuth is not configured' });
  }

  const loginHint =
    typeof req.query.login_hint === 'string'
      ? req.query.login_hint
      : typeof req.query.email === 'string'
        ? req.query.email
        : undefined;

  const state = jwt.sign(
    { purpose: OAUTH_STATE_PURPOSE, sub: req.user.email },
    config.jwtSecret,
    { algorithm: 'HS256', expiresIn: '10m' }
  );

  const url = buildNylasAuthUrl({ state, loginHint });
  return res.json({ url });
});

protectedMailboxesRouter.get('/', async (_req, res) => {
  try {
    const mailboxes = await Mailbox.find({}, 'email status provider dailyLimit connectedAt')
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ mailboxes });
  } catch (err) {
    console.error('Failed to list mailboxes:', err.message);
    return res.status(500).json({ error: 'Failed to list mailboxes' });
  }
});

protectedMailboxesRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid mailbox id' });
  }

  try {
    const mailbox = await Mailbox.findById(id);
    if (!mailbox) {
      return res.status(404).json({ error: 'Mailbox not found' });
    }

    if (mailbox.status !== 'disconnected' && mailbox.grantId) {
      try {
        await revokeNylasGrant(mailbox.grantId);
      } catch (err) {
        console.error('Failed to revoke Nylas grant:', err.message);
        return res.status(502).json({ error: 'Failed to revoke Nylas grant' });
      }
    }

    mailbox.status = 'disconnected';
    await mailbox.save();

    return res.json({
      mailbox: {
        _id: mailbox._id,
        email: mailbox.email,
        status: mailbox.status,
      },
    });
  } catch (err) {
    console.error('Failed to disconnect mailbox:', err.message);
    return res.status(500).json({ error: 'Failed to disconnect mailbox' });
  }
});

// TEMPORARY dev route for testing Phase 4 sending via a connected mailbox
protectedMailboxesRouter.post('/:id/test-send', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid mailbox id' });
  }

  const reqBody = req.body;
  if (!reqBody || typeof reqBody !== 'object' || Array.isArray(reqBody)) {
    return res.status(400).json({ error: 'Request body must be a JSON object' });
  }

  const { to, subject, body, replyToMessageId } = reqBody;
  if (
    typeof to !== 'string' ||
    !to.trim() ||
    typeof subject !== 'string' ||
    !subject.trim() ||
    typeof body !== 'string' ||
    !body.trim()
  ) {
    return res.status(400).json({ error: 'to, subject, and body are required strings' });
  }

  if (!EMAIL_REGEX.test(to.trim())) {
    return res.status(400).json({ error: 'to must be a valid email address' });
  }

  if (replyToMessageId !== undefined && typeof replyToMessageId !== 'string') {
    return res.status(400).json({ error: 'replyToMessageId must be a string' });
  }

  try {
    const mailbox = await Mailbox.findById(id);
    if (!mailbox) {
      return res.status(404).json({ error: 'Mailbox not found' });
    }

    if (mailbox.status !== 'connected' || !mailbox.grantId) {
      return res.status(400).json({ error: 'Mailbox is not connected' });
    }

    const result = await sendNylasMessage({
      grantId: mailbox.grantId,
      to: to.trim(),
      subject: subject.trim(),
      body,
      replyToMessageId,
    });

    return res.json(result);
  } catch (err) {
    console.error('Test send failed:', { status: err.status ?? null, reason: err.reason || err.message });
    const httpStatus =
      err.status && err.status !== 401 && err.status !== 403 ? err.status : 502;
    return res.status(httpStatus).json({
      error: err.reason || err.message,
      status: err.status ?? null,
      retryable: Boolean(err.retryable),
    });
  }
});
