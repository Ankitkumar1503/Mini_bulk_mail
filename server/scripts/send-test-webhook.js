import crypto from 'node:crypto';
import config from '../src/config.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      continue;
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = 'true';
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const secret = config.nylasWebhookSecret;

if (!secret) {
  console.error('NYLAS_WEBHOOK_SECRET is required in environment');
  process.exit(1);
}

const url = args.url || `http://127.0.0.1:${config.port}/api/webhooks/nylas`;
const grantId = args.grant || 'test-grant-id';
const fromEmail = args.from || 'prospect@example.org';
const threadId = args.thread || 'thread-test-1';
const subject = args.subject || 'Re: Quick question';
const body = args.body || 'Sounds good, let us schedule a quick call next week!';
const messageId = args['message-id'] || `test-msg-${Date.now()}`;
const repeat = Math.max(1, Number.parseInt(args.repeat || '1', 10) || 1);

const payload = {
  specversion: '1.0',
  type: 'message.created',
  source: '/google/emails/realtime',
  id: `evt-${messageId}`,
  time: Math.floor(Date.now() / 1000),
  data: {
    application_id: 'dev-test-app',
    grant_id: grantId,
    object: {
      id: messageId,
      grant_id: grantId,
      object: 'message',
      thread_id: threadId,
      subject,
      body: `<p>${body}</p>`,
      snippet: body.slice(0, 120),
      from: [{ name: 'Test Sender', email: fromEmail }],
      to: [{ name: 'Mailbox', email: 'sender@local.test' }],
      date: Math.floor(Date.now() / 1000),
    },
  },
};

const rawBody = JSON.stringify(payload);
const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

for (let attempt = 1; attempt <= repeat; attempt += 1) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-nylas-signature': signature,
    },
    body: rawBody,
  });
  const text = await response.text();
  console.log(JSON.stringify({ attempt, status: response.status, messageId, response: text }));
}
