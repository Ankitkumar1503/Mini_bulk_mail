import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import Campaign from '../models/Campaign.js';
import Mailbox from '../models/Mailbox.js';
import Prospect from '../models/Prospect.js';
import SendJob from '../models/SendJob.js';
import { parseProspectsCsv } from '../utils/csvImport.js';

const MAX_CSV_BYTES = 2 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CSV_BYTES,
    files: 1,
  },
});

function handleCsvUpload(req, res, next) {
  upload.any()(req, res, (err) => {
    if (!err) {
      return next();
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: err.message });
    }
    return res.status(400).json({ error: 'Invalid multipart upload' });
  });
}

async function validateCampaignPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, error: 'Request body must be a JSON object' };
  }

  const { name, mailboxId, steps } = body;
  if (typeof name !== 'string' || !name.trim()) {
    return { status: 400, error: 'Campaign name is required' };
  }

  if (typeof mailboxId !== 'string' || !mongoose.isValidObjectId(mailboxId)) {
    return { status: 400, error: 'Valid mailboxId is required' };
  }

  const mailbox = await Mailbox.findById(mailboxId).lean();
  if (!mailbox) {
    return { status: 404, error: 'Mailbox not found' };
  }
  if (mailbox.status !== 'connected') {
    return { status: 400, error: 'Mailbox must be connected' };
  }

  if (!Array.isArray(steps) || steps.length === 0) {
    return { status: 400, error: 'At least one campaign step is required' };
  }

  const normalizedSteps = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      return { status: 400, error: `Step ${i + 1} must be an object` };
    }
    if (!Number.isInteger(step.order) || step.order !== i + 1) {
      return { status: 400, error: `Steps must be 1-based and ordered (expected order ${i + 1})` };
    }
    if (typeof step.subject !== 'string' || !step.subject.trim()) {
      return { status: 400, error: `Step ${i + 1} subject is required` };
    }
    if (typeof step.body !== 'string' || !step.body.trim()) {
      return { status: 400, error: `Step ${i + 1} body is required` };
    }
    if (typeof step.delayMinutes !== 'number' || !Number.isFinite(step.delayMinutes) || step.delayMinutes < 0) {
      return { status: 400, error: `Step ${i + 1} delayMinutes must be >= 0` };
    }

    normalizedSteps.push({
      order: step.order,
      subject: step.subject.trim(),
      body: step.body.trim(),
      delayMinutes: step.delayMinutes,
    });
  }

  return {
    data: {
      name: name.trim(),
      mailboxId,
      steps: normalizedSteps,
    },
  };
}

function emptyCounts() {
  return { active: 0, replied: 0, completed: 0, failed: 0, total: 0 };
}

async function getProspectCountsByCampaign(campaignIds) {
  const map = new Map();
  if (campaignIds.length === 0) {
    return map;
  }

  const rows = await Prospect.aggregate([
    { $match: { campaignId: { $in: campaignIds } } },
    {
      $group: {
        _id: { campaignId: '$campaignId', status: '$status' },
        count: { $sum: 1 },
      },
    },
  ]);

  for (const row of rows) {
    const key = String(row._id.campaignId);
    const counts = map.get(key) || emptyCounts();
    if (row._id.status in counts) {
      counts[row._id.status] = row.count;
    }
    counts.total += row.count;
    map.set(key, counts);
  }

  return map;
}

function getWriteErrorCode(writeErr) {
  return writeErr?.code ?? writeErr?.err?.code;
}

function isDuplicateKeyOnlyError(err) {
  const writeErrors = Array.isArray(err?.writeErrors) ? err.writeErrors : [];
  if (writeErrors.length > 0) {
    return writeErrors.every((e) => getWriteErrorCode(e) === 11000);
  }
  return err?.code === 11000;
}

function countDuplicateErrors(err) {
  const writeErrors = Array.isArray(err?.writeErrors) ? err.writeErrors : [];
  return writeErrors.length > 0 ? writeErrors.length : 1;
}

const campaignsRouter = express.Router();

campaignsRouter.post('/', async (req, res) => {
  try {
    const validation = await validateCampaignPayload(req.body);
    if (validation.error) {
      return res.status(validation.status).json({ error: validation.error });
    }

    const campaign = await Campaign.create({
      ...validation.data,
      status: 'draft',
    });

    return res.status(201).json({ campaign });
  } catch (err) {
    console.error('Failed to create campaign:', err.message);
    return res.status(500).json({ error: 'Failed to create campaign' });
  }
});

campaignsRouter.get('/', async (_req, res) => {
  try {
    const campaigns = await Campaign.find().sort({ createdAt: -1 }).lean();
    const countsMap = await getProspectCountsByCampaign(campaigns.map((c) => c._id));

    const result = campaigns.map((campaign) => ({
      ...campaign,
      prospectCounts: countsMap.get(String(campaign._id)) || emptyCounts(),
    }));

    return res.json({ campaigns: result });
  } catch (err) {
    console.error('Failed to list campaigns:', err.message);
    return res.status(500).json({ error: 'Failed to list campaigns' });
  }
});

campaignsRouter.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const campaign = await Campaign.findById(id).lean();
    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    const countsMap = await getProspectCountsByCampaign([campaign._id]);
    return res.json({
      campaign: {
        ...campaign,
        prospectCounts: countsMap.get(String(campaign._id)) || emptyCounts(),
      },
    });
  } catch (err) {
    console.error('Failed to fetch campaign:', err.message);
    return res.status(500).json({ error: 'Failed to fetch campaign' });
  }
});

campaignsRouter.put('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const existing = await Campaign.findById(id).lean();
    if (!existing) {
      return res.status(404).json({ error: 'Campaign not found' });
    }
    if (existing.status !== 'draft') {
      return res.status(409).json({ error: 'Only draft campaigns can be updated' });
    }

    const validation = await validateCampaignPayload(req.body);
    if (validation.error) {
      return res.status(validation.status).json({ error: validation.error });
    }

    const updated = await Campaign.findOneAndUpdate(
      { _id: id, status: 'draft' },
      { $set: validation.data },
      { new: true, runValidators: true }
    );

    if (!updated) {
      return res.status(409).json({ error: 'Only draft campaigns can be updated' });
    }

    return res.json({ campaign: updated });
  } catch (err) {
    console.error('Failed to update campaign:', err.message);
    return res.status(500).json({ error: 'Failed to update campaign' });
  }
});

campaignsRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const deleted = await Campaign.findOneAndDelete({ _id: id, status: 'draft' });
    if (!deleted) {
      const exists = await Campaign.exists({ _id: id });
      if (!exists) {
        return res.status(404).json({ error: 'Campaign not found' });
      }
      return res.status(409).json({ error: 'Only draft campaigns can be deleted' });
    }

    await Prospect.deleteMany({ campaignId: id });
    return res.json({ deleted: true, id: String(id) });
  } catch (err) {
    console.error('Failed to delete campaign:', err.message);
    return res.status(500).json({ error: 'Failed to delete campaign' });
  }
});

async function ensureDraftCampaign(req, res, next) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const campaign = await Campaign.findById(id).lean();
    if (!campaign) {
      return res.status(404).json({ error: 'Campaign not found' });
    }
    if (campaign.status !== 'draft') {
      return res.status(409).json({ error: 'Prospects can only be imported into draft campaigns' });
    }
    req.campaign = campaign;
    return next();
  } catch (err) {
    console.error('Failed to load campaign for import:', err.message);
    return res.status(500).json({ error: 'Failed to load campaign' });
  }
}

campaignsRouter.post(
  '/:id/prospects/import',
  ensureDraftCampaign,
  handleCsvUpload,
  async (req, res) => {
    const file = Array.isArray(req.files) ? req.files[0] : req.file;
    if (!file || !file.buffer) {
      return res.status(400).json({ error: 'CSV file is required' });
    }

    try {
      const { total, validDocs, invalid } = parseProspectsCsv(file.buffer, req.campaign._id);

      let imported = 0;
      let duplicates = 0;

      if (validDocs.length > 0) {
        try {
          const inserted = await Prospect.insertMany(validDocs, { ordered: false });
          imported = inserted.length;
        } catch (err) {
          if (!isDuplicateKeyOnlyError(err)) {
            throw err;
          }
          duplicates = countDuplicateErrors(err);
          imported =
            typeof err?.result?.insertedCount === 'number'
              ? err.result.insertedCount
              : Array.isArray(err?.insertedDocs)
                ? err.insertedDocs.length
                : validDocs.length - duplicates;
        }
      }

      return res.json({ total, imported, duplicates, invalid });
    } catch (err) {
      if (err.status === 400) {
        return res.status(400).json({ error: err.message });
      }
      console.error('Failed to import prospects:', err.message);
      return res.status(500).json({ error: 'Failed to import prospects' });
    }
  }
);

campaignsRouter.get('/:id/prospects', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const campaignExists = await Campaign.exists({ _id: id });
    if (!campaignExists) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    const docs = await Prospect.find(
      { campaignId: id },
      'firstName lastName email company title status currentStep'
    )
      .sort({ createdAt: 1 })
      .lean();

    const prospects = docs.map((p) => ({
      _id: p._id,
      name: [p.firstName, p.lastName].filter(Boolean).join(' '),
      firstName: p.firstName,
      lastName: p.lastName,
      email: p.email,
      company: p.company,
      title: p.title,
      status: p.status,
      currentStep: p.currentStep,
    }));

    return res.json({ prospects });
  } catch (err) {
    console.error('Failed to list prospects:', err.message);
    return res.status(500).json({ error: 'Failed to list prospects' });
  }
});

campaignsRouter.get('/:id/jobs-summary', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const campaignExists = await Campaign.exists({ _id: id });
    if (!campaignExists) {
      return res.status(404).json({ error: 'Campaign not found' });
    }

    const summary = {
      queued: 0,
      processing: 0,
      sent: 0,
      failed: 0,
      cancelled: 0,
    };

    const rows = await SendJob.aggregate([
      { $match: { campaignId: new mongoose.Types.ObjectId(id) } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);

    for (const row of rows) {
      if (row._id in summary) {
        summary[row._id] = row.count;
      }
    }

    return res.json({ summary });
  } catch (err) {
    console.error('Failed to load jobs summary:', err.message);
    return res.status(500).json({ error: 'Failed to load jobs summary' });
  }
});

campaignsRouter.post('/:id/activate', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'Invalid campaign id' });
  }

  try {
    const existing = await Campaign.findById(id).lean();
    if (!existing) {
      return res.status(404).json({ error: 'Campaign not found' });
    }
    if (existing.status !== 'draft') {
      return res.status(409).json({ error: 'Campaign is already active' });
    }

    if (!Array.isArray(existing.steps) || existing.steps.length < 2) {
      return res.status(400).json({ error: 'Campaign must have at least 2 steps to activate' });
    }

    const mailbox = await Mailbox.findById(existing.mailboxId).lean();
    if (!mailbox || mailbox.status !== 'connected') {
      return res.status(400).json({ error: 'Campaign mailbox must be connected' });
    }

    const activeProspects = await Prospect.find(
      { campaignId: existing._id, status: 'active' },
      '_id'
    ).lean();

    if (activeProspects.length === 0) {
      return res.status(400).json({ error: 'Campaign must have at least 1 active prospect' });
    }

    const now = new Date();
    const activated = await Campaign.findOneAndUpdate(
      { _id: id, status: 'draft' },
      { $set: { status: 'active', activatedAt: now } },
      { new: true }
    );

    if (!activated) {
      return res.status(409).json({ error: 'Campaign is already active' });
    }

    const dueAt = new Date(now.getTime() + activated.steps[0].delayMinutes * 60 * 1000);
    const jobs = activeProspects.map((prospect) => ({
      campaignId: activated._id,
      prospectId: prospect._id,
      mailboxId: activated.mailboxId,
      stepIndex: 0,
      status: 'queued',
      dueAt,
    }));

    let jobsCreated = 0;
    try {
      const inserted = await SendJob.insertMany(jobs, { ordered: false });
      jobsCreated = inserted.length;
    } catch (err) {
      if (!isDuplicateKeyOnlyError(err)) {
        throw err;
      }
      jobsCreated = jobs.length - countDuplicateErrors(err);
    }

    return res.json({ campaign: activated, jobsCreated });
  } catch (err) {
    console.error('Failed to activate campaign:', err.message);
    return res.status(500).json({ error: 'Failed to activate campaign' });
  }
});

export default campaignsRouter;
