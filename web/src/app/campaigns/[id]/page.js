'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../../lib/api';

const CAMPAIGN_STATUS_STYLES = {
  active: 'bg-emerald-100 text-emerald-800',
  completed: 'bg-blue-100 text-blue-800',
  draft: 'bg-amber-100 text-amber-800',
};

const PROSPECT_STATUS_STYLES = {
  active: 'bg-sky-100 text-sky-800',
  replied: 'bg-emerald-100 text-emerald-800 font-semibold',
  completed: 'bg-slate-200 text-slate-800',
  failed: 'bg-red-100 text-red-800',
};

export default function CampaignDetailPage() {
  const { id } = useParams();
  const router = useRouter();
  const [campaign, setCampaign] = useState(null);
  const [mailboxEmail, setMailboxEmail] = useState('');
  const [prospects, setProspects] = useState([]);
  const [jobsSummary, setJobsSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedFile, setSelectedFile] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importReport, setImportReport] = useState(null);
  const [activating, setActivating] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      setError('');
      try {
        const [campData, prospectsData, mailboxesData, jobsSummaryData] = await Promise.all([
          apiFetch(`/api/campaigns/${id}`),
          apiFetch(`/api/campaigns/${id}/prospects`),
          apiFetch('/api/mailboxes'),
          apiFetch(`/api/campaigns/${id}/jobs-summary`),
        ]);
        const loadedCampaign = campData.campaign;
        setCampaign(loadedCampaign);
        setProspects(prospectsData.prospects || []);
        setJobsSummary(jobsSummaryData.summary || null);
        const matchedMb = (mailboxesData.mailboxes || []).find(
          (mb) => mb._id === loadedCampaign.mailboxId
        );
        setMailboxEmail(matchedMb ? matchedMb.email : loadedCampaign.mailboxId);
      } catch (err) {
        setError(err.message || 'Failed to load campaign');
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [id]
  );

  useEffect(() => {
    loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (campaign?.status !== 'active') {
      return undefined;
    }
    const timer = setInterval(() => {
      loadAll(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [campaign?.status, loadAll]);

  async function handleCsvImport(e) {
    e.preventDefault();
    if (!selectedFile) {
      setError('Please choose a CSV file first.');
      return;
    }

    setImporting(true);
    setError('');
    setImportReport(null);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      const report = await apiFetch(`/api/campaigns/${id}/prospects/import`, {
        method: 'POST',
        body: formData,
      });
      setImportReport(report);
      setSelectedFile(null);
      await loadAll(true);
    } catch (err) {
      setError(err.message || 'CSV import failed');
    } finally {
      setImporting(false);
    }
  }

  async function handleActivate() {
    if (activating) {
      return;
    }
    const confirmed = window.confirm(
      'Activate this campaign? Step 1 jobs will be queued for all active prospects.'
    );
    if (!confirmed) {
      return;
    }

    setActivating(true);
    setError('');
    try {
      await apiFetch(`/api/campaigns/${id}/activate`, { method: 'POST' });
      await loadAll(true);
    } catch (err) {
      setError(err.message || 'Failed to activate campaign');
    } finally {
      setActivating(false);
    }
  }

  async function handleDelete() {
    if (deleting || !campaign) {
      return;
    }
    const confirmed = window.confirm(
      `Delete draft campaign "${campaign.name}" and all its prospects?`
    );
    if (!confirmed) {
      return;
    }

    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/campaigns/${id}`, { method: 'DELETE' });
      router.replace('/campaigns');
    } catch (err) {
      setError(err.message || 'Failed to delete campaign');
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
        Loading campaign...
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="space-y-4">
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error || 'Campaign not found.'}
        </div>
        <Link href="/campaigns" className="text-sm text-slate-700 underline">
          Back to campaigns
        </Link>
      </div>
    );
  }

  const counts = campaign.prospectCounts || {
    total: 0,
    active: 0,
    replied: 0,
    completed: 0,
    failed: 0,
  };
  const isDraft = campaign.status === 'draft';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-semibold text-slate-900">{campaign.name}</h1>
            <span
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                CAMPAIGN_STATUS_STYLES[campaign.status] || CAMPAIGN_STATUS_STYLES.draft
              }`}
            >
              {campaign.status}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500">Mailbox: {mailboxEmail}</p>
        </div>

        <div className="flex items-center gap-3">
          {isDraft && prospects.length > 0 && (
            <button
              type="button"
              onClick={handleActivate}
              disabled={activating || deleting}
              className="rounded bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activating ? 'Activating...' : 'Activate'}
            </button>
          )}
          {isDraft && (
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleting || activating}
              className="rounded border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deleting ? 'Deleting...' : 'Delete'}
            </button>
          )}
          <Link href="/campaigns" className="text-sm text-slate-600 hover:text-slate-900">
            Back to campaigns
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          ['Total', counts.total],
          ['Active', counts.active],
          ['Replied', counts.replied],
          ['Completed', counts.completed],
          ['Failed', counts.failed],
        ].map(([label, value]) => (
          <div key={label} className="rounded border border-slate-200 bg-white p-3">
            <div className="text-xs text-slate-500">{label}</div>
            <div className="mt-1 text-lg font-semibold text-slate-900">{value ?? 0}</div>
          </div>
        ))}
      </div>

      {jobsSummary && (
        <section className="space-y-2 rounded border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-medium text-slate-900">Send Jobs Summary</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              ['queued', 'Queued'],
              ['processing', 'Processing'],
              ['sent', 'Sent'],
              ['failed', 'Failed'],
              ['cancelled', 'Cancelled'],
            ].map(([key, label]) => (
              <div key={key} className="rounded border border-slate-200 bg-slate-50 p-2.5">
                <div className="text-xs text-slate-500">{label}</div>
                <div className="mt-0.5 text-base font-semibold text-slate-900">
                  {jobsSummary[key] ?? 0}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3 rounded border border-slate-200 bg-white p-4">
        <h2 className="text-base font-medium text-slate-900">Sequence Steps</h2>
        <div className="space-y-3">
          {(campaign.steps || []).map((step) => (
            <div key={step.order} className="rounded border border-slate-200 bg-slate-50 p-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="font-semibold text-slate-800">Step {step.order}</span>
                <span>Delay: {step.delayMinutes} min</span>
              </div>
              <div className="mt-1 text-sm font-medium text-slate-900">
                Subject: {step.subject}
              </div>
              <pre className="mt-1 whitespace-pre-wrap font-sans text-sm text-slate-700">
                {step.body}
              </pre>
            </div>
          ))}
        </div>
      </section>

      {isDraft && (
        <section className="space-y-3 rounded border border-slate-200 bg-white p-4">
          <h2 className="text-base font-medium text-slate-900">Import Prospects (CSV)</h2>
          <p className="text-xs text-slate-500">
            Expected columns: <code>firstName,lastName,email,company,title</code>
          </p>
          <form onSubmit={handleCsvImport} className="flex flex-wrap items-center gap-3">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="text-sm text-slate-700"
            />
            <button
              type="submit"
              disabled={importing || !selectedFile}
              className="rounded bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {importing ? 'Uploading...' : 'Import CSV'}
            </button>
          </form>

          {importReport && (
            <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="font-medium text-slate-900">
                Import Report — Total: {importReport.total}, Imported: {importReport.imported},
                Duplicates: {importReport.duplicates}, Invalid:{' '}
                {importReport.invalid?.length ?? 0}
              </div>
              {Array.isArray(importReport.invalid) && importReport.invalid.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead>
                      <tr className="text-left text-slate-500">
                        <th className="py-1 pr-4">Row</th>
                        <th className="py-1">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {importReport.invalid.map((item, idx) => (
                        <tr key={`${item.row}-${idx}`}>
                          <td className="py-1 pr-4 font-medium">{item.row}</td>
                          <td className="py-1 text-red-700">{item.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <section className="space-y-3 rounded border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium text-slate-900">Prospects</h2>
          {campaign.status === 'active' && (
            <span className="text-xs text-slate-500">Auto-refreshing every 5s</span>
          )}
        </div>

        {prospects.length === 0 ? (
          <div className="text-sm text-slate-500">
            No prospects imported yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Email</th>
                  <th className="px-3 py-2">Company</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Current Step</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {prospects.map((p) => (
                  <tr key={p._id}>
                    <td className="px-3 py-2 font-medium text-slate-900">{p.name}</td>
                    <td className="px-3 py-2 text-slate-600">{p.email}</td>
                    <td className="px-3 py-2 text-slate-600">{p.company || '-'}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                          PROSPECT_STATUS_STYLES[p.status] || 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-600">{p.currentStep ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
