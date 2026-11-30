import jwt from 'jsonwebtoken';
import config from '../config.js';

export function requireAuth(req, res, next) {
  if (!config.jwtSecret) {
    return res.status(500).json({ error: 'Authentication is not configured' });
  }

  const authHeader = req.headers.authorization;
  const match = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(\S+)$/i) : null;

  if (!match) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const payload = jwt.verify(match[1], config.jwtSecret, { algorithms: ['HS256'] });
    if (
      !payload ||
      typeof payload !== 'object' ||
      !payload.sub ||
      'purpose' in payload ||
      payload.role !== 'operator'
    ) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    req.user = {
      email: payload.sub,
      role: payload.role,
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}
