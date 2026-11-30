'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';

const CLASSIFICATION_STYLES = {
  INTERESTED: 'bg-emerald-100 text-emerald-800',
  NOT_INTERESTED: 'bg-red-100 text-red-800',
  OOO_AUTOMATED: 'bg-amber-100 text-amber-800',
  OTHER: 'bg-slate-200 text-slate-700',
};

export default function InboxPage() {
  const [replies, setReplies] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [campaignId, setCampaignId] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadInbox = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      setError('');
      try {
        const query = campaignId ? `?campaignId=${encodeURIComponent(campaignId)}` : '';
        const [repliesData, campaignsData] = await Promise.all([
          apiFetch(`/api/replies${query}`),
          apiFetch('/api/campaigns'),
        ]);
        setReplies(repliesData.replies || []);
        setCampaigns(campaignsData.campaigns || []);
      } catch (err) {
        setError(err.message || 'Failed to load inbox');
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [campaignId]
  );

  useEffect(() => {
    loadInbox(false);
    const timer = setInterval(() => {
      loadInbox(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [loadInbox]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Inbox</h1>
          <p className="text-xs text-slate-500">
            Matched inbound replies (auto-refreshing every 5s). Click a row to expand full body.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="campaign-filter" className="text-sm text-slate-600">
            Campaign:
          </label>
          <select
            id="campaign-filter"
            value={campaignId}
            onChange={(e) => {
              setCampaignId(e.target.value);
              setExpandedId(null);
            }}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-slate-900 focus:outline-none"
          >
            <option value="">All campaigns</option>
            {campaigns.map((c) => (
              <option key={c._id} value={c._id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading replies...
        </div>
      ) : replies.length === 0 ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          {campaignId
            ? 'No replies matched for the selected campaign yet.'
            : 'No matched replies yet.'}
        </div>
      ) : (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Sender</th>
                <th className="px-4 py-3">Campaign</th>
                <th className="px-4 py-3">Prospect</th>
                <th className="px-4 py-3">Subject</th>
                <th className="px-4 py-3">Snippet</th>
                <th className="px-4 py-3">Classification</th>
                <th className="px-4 py-3">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {replies.map((reply) => {
                const isExpanded = expandedId === reply._id;
                const badgeClass =
                  CLASSIFICATION_STYLES[reply.classification] || CLASSIFICATION_STYLES.OTHER;

                return (
                  <Fragment key={reply._id}>
                    <tr
                      onClick={() => setExpandedId(isExpanded ? null : reply._id)}
                      className="cursor-pointer hover:bg-slate-50"
                    >
                      <td className="px-4 py-3 font-medium text-slate-900">{reply.fromEmail}</td>
                      <td className="px-4 py-3 text-slate-600">{reply.campaignName || '-'}</td>
                      <td className="px-4 py-3 text-slate-600">{reply.prospectName || '-'}</td>
                      <td className="px-4 py-3 text-slate-900">{reply.subject || '(no subject)'}</td>
                      <td className="max-w-xs truncate px-4 py-3 text-slate-600">
                        {reply.bodySnippet || '-'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${badgeClass}`}
                        >
                          {reply.classification}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                        {reply.receivedAt ? new Date(reply.receivedAt).toLocaleString() : '-'}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-slate-50">
                        <td colSpan={7} className="px-4 py-4">
                          <div className="text-xs font-medium uppercase text-slate-500">
                            Full Message Body
                          </div>
                          <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-slate-800">
                            {reply.body || reply.bodySnippet || '(empty body)'}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
