import express from 'express';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import Reply from '../models/Reply.js';
import SendJob from '../models/SendJob.js';

const dashboardRouter = express.Router();

dashboardRouter.get('/stats', async (_req, res) => {
  try {
    const [
      totalProspects,
      sentEmails,
      simulatedSends,
      replies,
      interestedReplies,
      failedSends,
      activeCampaigns,
    ] = await Promise.all([
      Prospect.countDocuments(),
      SendJob.countDocuments({ status: 'sent', simulated: { $ne: true } }),
      SendJob.countDocuments({ status: 'sent', simulated: true }),
      Reply.countDocuments(),
      Reply.countDocuments({ classification: 'INTERESTED' }),
      SendJob.countDocuments({ status: 'failed' }),
      Campaign.countDocuments({ status: 'active' }),
    ]);

    return res.json({
      totalProspects,
      sentEmails,
      simulatedSends,
      replies,
      interestedReplies,
      failedSends,
      activeCampaigns,
    });
  } catch (err) {
    console.error('Failed to load dashboard stats:', err.message);
    return res.status(500).json({ error: 'Failed to load dashboard stats' });
  }
});

export default dashboardRouter;
