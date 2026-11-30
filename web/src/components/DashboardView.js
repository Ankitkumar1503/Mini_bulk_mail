'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

const STAT_CARDS = [
  ['totalProspects', 'Total prospects'],
  ['sentEmails', 'Sent emails'],
  ['replies', 'Replies'],
  ['interestedReplies', 'Interested replies'],
  ['failedSends', 'Failed sends'],
  ['activeCampaigns', 'Active campaigns'],
];

export default function DashboardView() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadStats = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError('');
    try {
      const data = await apiFetch('/api/dashboard/stats');
      setStats(data);
    } catch (err) {
      setError(err.message || 'Failed to load dashboard stats');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadStats(false);
    const timer = setInterval(() => {
      loadStats(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [loadStats]);

  const hasActivity =
    stats &&
    (stats.totalProspects > 0 ||
      stats.sentEmails > 0 ||
      stats.simulatedSends > 0 ||
      stats.replies > 0 ||
      stats.activeCampaigns > 0);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Dashboard</h1>
        <span className="text-xs text-slate-500">Auto-refreshing every 5s</span>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading dashboard metrics...
        </div>
      ) : !stats ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          No dashboard metrics available yet.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {STAT_CARDS.map(([key, label]) => (
              <div key={key} className="rounded border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium uppercase text-slate-500">{label}</div>
                <div className="mt-2 text-2xl font-semibold text-slate-900">
                  {stats[key] ?? 0}
                </div>
              </div>
            ))}
          </div>

          <p className="text-xs text-slate-500">
            Simulated sends (DRY_RUN):{' '}
            <span className="font-medium text-slate-700">{stats.simulatedSends ?? 0}</span> —
            tracked separately from real sent emails.
          </p>

          {!hasActivity && (
            <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-600">
              No outreach activity yet. Start by{' '}
              <Link href="/mailboxes" className="font-medium text-slate-900 underline">
                connecting a mailbox
              </Link>{' '}
              and{' '}
              <Link href="/campaigns/new" className="font-medium text-slate-900 underline">
                creating a campaign
              </Link>
              .
            </div>
          )}
        </>
      )}
    </div>
  );
}
