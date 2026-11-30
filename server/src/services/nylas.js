import config from '../config.js';

function getNylasBaseUri() {
  return (config.nylasApiUri || 'https://api.us.nylas.com').replace(/\/$/, '');
}

function getClientSecret() {
  return config.nylasClientSecret || config.nylasApiKey;
}

export function buildNylasAuthUrl({ state, loginHint }) {
  if (!config.nylasClientId || !config.nylasRedirectUri) {
    throw new Error('Nylas OAuth configuration is incomplete');
  }

  const url = new URL(`${getNylasBaseUri()}/v3/connect/auth`);
  url.searchParams.set('client_id', config.nylasClientId);
  url.searchParams.set('redirect_uri', config.nylasRedirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);

  if (typeof loginHint === 'string' && loginHint.trim()) {
    url.searchParams.set('login_hint', loginHint.trim());
  }

  return url.toString();
}

export async function exchangeNylasCode(code) {
  const clientSecret = getClientSecret();
  if (!config.nylasClientId || !clientSecret || !config.nylasRedirectUri) {
    throw new Error('Nylas token exchange configuration is incomplete');
  }

  const response = await fetch(`${getNylasBaseUri()}/v3/connect/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: config.nylasClientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.nylasRedirectUri,
    }),
  });

  if (!response.ok) {
    let errorBody = '';
    try {
      errorBody = (await response.text()).slice(0, 300);
    } catch {
      errorBody = '';
    }
    const suffix = errorBody ? `: ${errorBody}` : '';
    throw new Error(`Nylas token exchange failed with status ${response.status}${suffix}`);
  }

  const data = await response.json();
  if (!data?.grant_id) {
    throw new Error('Nylas token response missing grant_id');
  }

  return {
    grantId: data.grant_id,
    email: data.email || '',
    provider: data.provider || '',
  };
}

export async function getNylasGrant(grantId) {
  if (!config.nylasApiKey) {
    throw new Error('NYLAS_API_KEY is not configured');
  }

  const response = await fetch(
    `${getNylasBaseUri()}/v3/grants/${encodeURIComponent(grantId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.nylasApiKey}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(`Nylas grant lookup failed with status ${response.status}`);
  }

  const body = await response.json();
  const grant = body?.data ?? body;

  return {
    grantId: grant?.id || grantId,
    email: grant?.email || '',
    provider: grant?.provider || '',
  };
}

export async function getNylasMessage({ grantId, messageId, timeoutMs = 15000 }) {
  if (!config.nylasApiKey) {
    throw new Error('NYLAS_API_KEY is not configured');
  }

  const response = await fetch(
    `${getNylasBaseUri()}/v3/grants/${encodeURIComponent(grantId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.nylasApiKey}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    }
  );

  if (!response.ok) {
    throw new Error(`Nylas message lookup failed with status ${response.status}`);
  }

  const body = await response.json();
  return body?.data ?? body;
}

export async function revokeNylasGrant(grantId) {
  if (!config.nylasApiKey) {
    throw new Error('NYLAS_API_KEY is not configured');
  }

  const response = await fetch(
    `${getNylasBaseUri()}/v3/grants/${encodeURIComponent(grantId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${config.nylasApiKey}`,
      },
    }
  );

  if (response.status === 404) {
    return;
  }

  if (!response.ok) {
    throw new Error(`Nylas grant revocation failed with status ${response.status}`);
  }
}

const DEFAULT_SEND_TIMEOUT_MS = 15000;

function createNylasError(message, { status = null, retryable = false, reason = '' } = {}) {
  const err = new Error(message);
  err.name = 'NylasError';
  err.status = status;
  err.retryable = retryable;
  err.reason = reason || message;
  return err;
}

function normalizeRecipients(to) {
  const list = Array.isArray(to) ? to : [to];
  return list
    .map((item) => {
      if (typeof item === 'string') {
        return { email: item.trim() };
      }
      if (item && typeof item === 'object' && typeof item.email === 'string') {
        return {
          email: item.email.trim(),
          ...(typeof item.name === 'string' && item.name.trim() ? { name: item.name.trim() } : {}),
        };
      }
      return null;
    })
    .filter((item) => item && item.email);
}

async function extractErrorReason(response) {
  try {
    const data = await response.json();
    const raw = data?.error?.message || data?.message || response.statusText || 'request_failed';
    return String(raw).slice(0, 200);
  } catch {
    return response.statusText || 'request_failed';
  }
}

function plainTextToSafeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');
}

export async function sendNylasMessage({
  grantId,
  to,
  subject,
  body,
  replyToMessageId,
  timeoutMs = DEFAULT_SEND_TIMEOUT_MS,
}) {
  const recipients = normalizeRecipients(to);
  if (!grantId || recipients.length === 0) {
    throw createNylasError('grantId and recipient email are required', {
      status: 400,
      retryable: false,
      reason: 'invalid_send_params',
    });
  }

  if (config.dryRun) {
    console.log('[SIMULATED] Nylas message send (DRY_RUN=true):', {
      grantId,
      to: recipients.map((r) => r.email),
      subject,
      replyToMessageId: replyToMessageId || null,
    });
    return { messageId: null, threadId: null, simulated: true };
  }

  if (!config.nylasApiKey) {
    throw createNylasError('NYLAS_API_KEY is not configured', {
      status: 500,
      retryable: false,
      reason: 'nylas_not_configured',
    });
  }

  const payload = {
    to: recipients,
    subject,
    body: plainTextToSafeHtml(body),
  };

  if (typeof replyToMessageId === 'string' && replyToMessageId.trim()) {
    payload.reply_to_message_id = replyToMessageId.trim();
  }

  let response;
  try {
    response = await fetch(
      `${getNylasBaseUri()}/v3/grants/${encodeURIComponent(grantId)}/messages/send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.nylasApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw createNylasError('Nylas send request timed out', {
        status: null,
        retryable: true,
        reason: 'request_timeout',
      });
    }

    const code = err?.cause?.code || err?.code || 'network_error';
    throw createNylasError(`Nylas send network error: ${code}`, {
      status: null,
      retryable: true,
      reason: String(code),
    });
  }

  if (!response.ok) {
    const status = response.status;
    const retryable = status === 429 || status >= 500;
    const reason = await extractErrorReason(response);
    throw createNylasError(`Nylas send failed (${status}): ${reason}`, {
      status,
      retryable,
      reason,
    });
  }

  const result = await response.json();
  const message = result?.data ?? result;

  if (!message?.id) {
    throw createNylasError('Nylas send response missing message id', {
      status: response.status,
      retryable: false,
      reason: 'invalid_response',
    });
  }

  return {
    messageId: message.id,
    threadId: message.thread_id ?? null,
  };
}
