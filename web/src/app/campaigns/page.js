'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';

const CAMPAIGN_STATUS_STYLES = {
  active: 'bg-emerald-100 text-emerald-800',
  completed: 'bg-blue-100 text-blue-800',
  draft: 'bg-amber-100 text-amber-800',
};

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState([]);
  const [mailboxMap, setMailboxMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState(null);
  const [error, setError] = useState('');

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [campData, mbData] = await Promise.all([
        apiFetch('/api/campaigns'),
        apiFetch('/api/mailboxes'),
      ]);
      const map = {};
      for (const mb of mbData.mailboxes || []) {
        map[mb._id] = mb.email;
      }
      setMailboxMap(map);
      setCampaigns(campData.campaigns || []);
    } catch (err) {
      setError(err.message || 'Failed to load campaigns');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  async function handleDelete(campaign) {
    const confirmed = window.confirm(
      `Delete draft campaign "${campaign.name}" and all its prospects?`
    );
    if (!confirmed) {
      return;
    }

    setDeletingId(campaign._id);
    setError('');
    try {
      await apiFetch(`/api/campaigns/${campaign._id}`, { method: 'DELETE' });
      await loadCampaigns();
    } catch (err) {
      setError(err.message || 'Failed to delete campaign');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Campaigns</h1>
        <Link
          href="/campaigns/new"
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          New campaign
        </Link>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading campaigns...
        </div>
      ) : campaigns.length === 0 ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          No campaigns yet. Click &quot;New campaign&quot; to create one.
        </div>
      ) : (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Mailbox</th>
                <th className="px-4 py-3">Steps</th>
                <th className="px-4 py-3">Prospects</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {campaigns.map((c) => {
                const counts = c.prospectCounts || {};
                const badgeClass =
                  CAMPAIGN_STATUS_STYLES[c.status] || CAMPAIGN_STATUS_STYLES.draft;
                return (
                  <tr key={c._id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium">
                      <Link
                        href={`/campaigns/${c._id}`}
                        className="text-slate-900 underline-offset-2 hover:underline"
                      >
                        {c.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${badgeClass}`}
                      >
                        {c.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {mailboxMap[c.mailboxId] || c.mailboxId}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {Array.isArray(c.steps) ? c.steps.length : 0}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      Total: {counts.total ?? 0} | Active: {counts.active ?? 0} | Replied:{' '}
                      {counts.replied ?? 0} | Completed: {counts.completed ?? 0} | Failed:{' '}
                      {counts.failed ?? 0}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {c.status === 'draft' ? (
                        <button
                          type="button"
                          onClick={() => handleDelete(c)}
                          disabled={deletingId === c._id}
                          className="rounded border border-red-300 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {deletingId === c._id ? 'Deleting...' : 'Delete'}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">-</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
