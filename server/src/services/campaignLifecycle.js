import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import SendJob from '../models/SendJob.js';

export async function completeCampaignIfDone(campaignId) {
  const [hasActiveProspect, hasPendingJob] = await Promise.all([
    Prospect.exists({ campaignId, status: 'active' }),
    SendJob.exists({ campaignId, status: { $in: ['queued', 'processing'] } }),
  ]);

  if (hasActiveProspect || hasPendingJob) {
    return false;
  }

  const result = await Campaign.updateOne(
    { _id: campaignId, status: 'active' },
    { $set: { status: 'completed', completedAt: new Date() } }
  );

  return result.modifiedCount > 0;
}
