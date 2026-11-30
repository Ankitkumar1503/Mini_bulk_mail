import 'dotenv/config';

const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 4000,
  mongodbUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/outreach_task',
  appUrl: process.env.APP_URL || '',
  frontendUrl: process.env.FRONTEND_URL || '',
  corsExtraOrigins: process.env.CORS_EXTRA_ORIGINS || '',
  jwtSecret: process.env.JWT_SECRET || '',
  adminEmail: process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminApiKey: process.env.ADMIN_API_KEY || '',

  workerPollMs: Number(process.env.WORKER_POLL_MS) || 3000,
  staleLockMs: Number(process.env.STALE_LOCK_MS) || 5 * 60 * 1000,
  maxSendAttempts: Number(process.env.MAX_SEND_ATTEMPTS) || 3,
  dailySendLimit: Number(process.env.DAILY_SEND_LIMIT) || 20,
  dryRun: process.env.DRY_RUN === 'true',

  nylasApiKey: process.env.NYLAS_API_KEY || '',
  nylasClientId: process.env.NYLAS_CLIENT_ID || '',
  nylasClientSecret: process.env.NYLAS_CLIENT_SECRET || '',
  nylasApiUri: process.env.NYLAS_API_URI || 'https://api.us.nylas.com',
  nylasRedirectUri: process.env.NYLAS_REDIRECT_URI || '',
  nylasWebhookSecret: process.env.NYLAS_WEBHOOK_SECRET || '',
  webhookDebug: process.env.WEBHOOK_DEBUG === 'true',

  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
};

const PLACEHOLDER_MARKERS = ['example.com', 'your-', 'change-me', 'replace_with'];

function hasPlaceholder(value) {
  const lower = String(value || '').toLowerCase();
  return PLACEHOLDER_MARKERS.some((marker) => lower.includes(marker));
}

export function warnMissingOrPlaceholderConfig() {
  const requiredChecks = [
    ['FRONTEND_URL', config.frontendUrl],
    ['APP_URL', config.appUrl],
    ['NYLAS_API_KEY', config.nylasApiKey],
    ['NYLAS_CLIENT_ID', config.nylasClientId],
    ['NYLAS_API_URI', config.nylasApiUri],
    ['NYLAS_REDIRECT_URI', config.nylasRedirectUri],
    ['NYLAS_WEBHOOK_SECRET', config.nylasWebhookSecret],
    ['JWT_SECRET', config.jwtSecret],
    ['ADMIN_EMAIL', config.adminEmail],
    ['ADMIN_PASSWORD', config.adminPassword],
  ];

  const missing = [];
  const placeholder = [];

  for (const [name, value] of requiredChecks) {
    if (!String(value || '').trim()) {
      missing.push(name);
    } else if (hasPlaceholder(value)) {
      placeholder.push(name);
    }
  }

  if (config.nylasClientSecret && hasPlaceholder(config.nylasClientSecret)) {
    placeholder.push('NYLAS_CLIENT_SECRET');
  }

  if (missing.length > 0) {
    console.warn(`WARNING: Missing required environment variable(s): ${missing.join(', ')}`);
  }
  if (placeholder.length > 0) {
    console.warn(
      `WARNING: Placeholder value detected in environment variable(s): ${placeholder.join(', ')}`
    );
  }
}

export default config;
