'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';

function MailboxesContent() {
  const searchParams = useSearchParams();
  const connectedParam = searchParams.get('connected');
  const errorParam = searchParams.get('error');

  const [mailboxes, setMailboxes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState(null);

  const loadMailboxes = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch('/api/mailboxes');
      setMailboxes(data.mailboxes || []);
    } catch (err) {
      setError(err.message || 'Failed to load mailboxes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMailboxes();
  }, [loadMailboxes, connectedParam, errorParam]);

  async function handleConnect() {
    setConnecting(true);
    setError('');
    try {
      const data = await apiFetch('/api/mailboxes/nylas/auth-url');
      window.location.href = data.url;
    } catch (err) {
      setError(err.message || 'Failed to start Nylas OAuth');
      setConnecting(false);
    }
  }

  async function handleDisconnect(mailbox) {
    const confirmed = window.confirm(
      `Disconnect mailbox ${mailbox.email}? Pending sends using this mailbox will stop.`
    );
    if (!confirmed) {
      return;
    }

    setDisconnectingId(mailbox._id);
    setError('');
    try {
      await apiFetch(`/api/mailboxes/${mailbox._id}`, { method: 'DELETE' });
      await loadMailboxes();
    } catch (err) {
      setError(err.message || 'Failed to disconnect mailbox');
    } finally {
      setDisconnectingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Mailboxes</h1>
        <button
          type="button"
          onClick={handleConnect}
          disabled={connecting}
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {connecting ? 'Redirecting...' : 'Connect mailbox'}
        </button>
      </div>

      {connectedParam === '1' && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          Mailbox connected successfully.
        </div>
      )}

      {errorParam && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          Mailbox connection error: {errorParam}
        </div>
      )}

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading mailboxes...
        </div>
      ) : mailboxes.length === 0 ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          No mailboxes connected yet. Click &quot;Connect mailbox&quot; to link one via Nylas.
        </div>
      ) : (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">Provider</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {mailboxes.map((mb) => (
                <tr key={mb._id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{mb.email}</td>
                  <td className="px-4 py-3 text-slate-600">{mb.provider || 'unknown'}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${
                        mb.status === 'connected'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {mb.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {mb.status === 'connected' ? (
                      <button
                        type="button"
                        onClick={() => handleDisconnect(mb)}
                        disabled={disconnectingId === mb._id}
                        className="rounded border border-red-300 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {disconnectingId === mb._id ? 'Disconnecting...' : 'Disconnect'}
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">Disconnected</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function MailboxesPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading mailboxes...
        </div>
      }
    >
      <MailboxesContent />
    </Suspense>
  );
}
