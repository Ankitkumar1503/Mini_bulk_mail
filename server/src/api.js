import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import config, { warnMissingOrPlaceholderConfig } from './config.js';
import { requireAuth } from './middleware/auth.js';
import { publicAuthRouter, protectedAuthRouter } from './routes/auth.js';
import { publicMailboxesRouter, protectedMailboxesRouter } from './routes/mailboxes.js';
import campaignsRouter from './routes/campaigns.js';
import webhooksRouter from './routes/webhooks.js';
import repliesRouter from './routes/replies.js';
import dashboardRouter from './routes/dashboard.js';

function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '');
}

function buildAllowedOrigins() {
  const origins = new Set();
  if (config.frontendUrl) {
    const normalized = normalizeOrigin(config.frontendUrl);
    if (normalized) {
      origins.add(normalized);
    }
  }
  if (config.corsExtraOrigins) {
    for (const part of config.corsExtraOrigins.split(',')) {
      const normalized = normalizeOrigin(part);
      if (normalized) {
        origins.add(normalized);
      }
    }
  }
  if (config.nodeEnv !== 'production') {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }
  return origins;
}

const allowedOrigins = buildAllowedOrigins();
const app = express();

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) {
        return callback(null, true);
      }
      if (allowedOrigins.has(normalizeOrigin(origin))) {
        return callback(null, true);
      }
      const err = new Error('Origin not allowed by CORS');
      err.status = 403;
      return callback(err);
    },
  })
);
app.use(
  express.json({
    type: ['application/json', 'application/*+json'],
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

app.use((err, _req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err?.status === 403) {
    return res.status(403).json({ error: err.message });
  }
  return next(err);
});

app.get('/health', (_req, res) => {
  const db = mongoose.STATES[mongoose.connection.readyState] ?? 'unknown';
  res.json({ ok: true, db });
});

const apiRouter = express.Router();

// Public /api routes must be mounted before requireAuth
apiRouter.use('/auth', publicAuthRouter);
apiRouter.use('/mailboxes', publicMailboxesRouter);
apiRouter.use('/webhooks', webhooksRouter);

// Protect all remaining /api routes
apiRouter.use(requireAuth);

// Protected /api routes
apiRouter.use('/auth', protectedAuthRouter);
apiRouter.use('/mailboxes', protectedMailboxesRouter);
apiRouter.use('/campaigns', campaignsRouter);
apiRouter.use('/replies', repliesRouter);
apiRouter.use('/dashboard', dashboardRouter);

app.use('/api', apiRouter);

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
  warnMissingOrPlaceholderConfig();

  mongoose.connection.on('error', (err) => {
    console.error('MongoDB connection error:', err.message);
  });

  mongoose
    .connect(config.mongodbUri)
    .then(() => {
      console.log('Connected to MongoDB');
    })
    .catch((err) => {
      console.error('MongoDB connection failed:', err.message);
    });

  app.listen(config.port, () => {
    console.log(`Server listening on port ${config.port}`);
  });
}

export default app;
