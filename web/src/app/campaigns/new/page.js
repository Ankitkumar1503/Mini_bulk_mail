'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../../lib/api';

function createEmptyStep(delayMinutes = 0) {
  return { subject: '', body: '', delayMinutes };
}

export default function NewCampaignPage() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [mailboxId, setMailboxId] = useState('');
  const [mailboxes, setMailboxes] = useState([]);
  const [loadingMailboxes, setLoadingMailboxes] = useState(true);
  const [steps, setSteps] = useState([createEmptyStep(0), createEmptyStep(1440)]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      setLoadingMailboxes(true);
      setError('');
      try {
        const data = await apiFetch('/api/mailboxes');
        if (!active) {
          return;
        }
        const connected = (data.mailboxes || []).filter((mb) => mb.status === 'connected');
        setMailboxes(connected);
        if (connected.length > 0) {
          setMailboxId((prev) => prev || connected[0]._id);
        }
      } catch (err) {
        if (active) {
          setError(err.message || 'Failed to load connected mailboxes');
        }
      } finally {
        if (active) {
          setLoadingMailboxes(false);
        }
      }
    }
    load();
    return () => {
      active = false;
    };
  }, []);

  function updateStep(index, field, value) {
    setSteps((prev) =>
      prev.map((step, i) => (i === index ? { ...step, [field]: value } : step))
    );
  }

  function addStep() {
    setSteps((prev) => [...prev, createEmptyStep(1440)]);
  }

  function removeStep(index) {
    if (steps.length <= 2) {
      return;
    }
    setSteps((prev) => prev.filter((_, i) => i !== index));
  }

  function validateForm() {
    if (!name.trim()) {
      return 'Campaign name is required.';
    }
    if (!mailboxId) {
      return 'Please select a connected mailbox.';
    }
    if (steps.length < 2) {
      return 'Campaigns require at least 2 steps.';
    }
    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i];
      if (!s.subject.trim()) {
        return `Step ${i + 1}: subject is required.`;
      }
      if (!s.body.trim()) {
        return `Step ${i + 1}: body is required.`;
      }
      const delay = Number(s.delayMinutes);
      if (!Number.isFinite(delay) || delay < 0) {
        return `Step ${i + 1}: delay minutes must be 0 or greater.`;
      }
    }
    return null;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const validationError = validateForm();
    if (validationError) {
      setError(validationError);
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        mailboxId,
        steps: steps.map((step, idx) => ({
          order: idx + 1,
          subject: step.subject.trim(),
          body: step.body.trim(),
          delayMinutes: Number(step.delayMinutes),
        })),
      };
      const data = await apiFetch('/api/campaigns', {
        method: 'POST',
        body: payload,
      });
      router.push(`/campaigns/${data.campaign._id}`);
    } catch (err) {
      setError(err.message || 'Failed to create campaign');
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">New Campaign</h1>
        <Link href="/campaigns" className="text-sm text-slate-600 hover:text-slate-900">
          Back to campaigns
        </Link>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}

      {loadingMailboxes ? (
        <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading connected mailboxes...
        </div>
      ) : mailboxes.length === 0 ? (
        <div className="rounded border border-amber-200 bg-amber-50 p-6 text-sm text-amber-800">
          No connected mailboxes available.{' '}
          <Link href="/mailboxes" className="font-medium underline">
            Connect a mailbox
          </Link>{' '}
          before creating a campaign.
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6 rounded border border-slate-200 bg-white p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="campaign-name" className="block text-sm font-medium text-slate-700">
                Campaign name
              </label>
              <input
                id="campaign-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Q4 Outbound"
                className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mailbox-select" className="block text-sm font-medium text-slate-700">
                Sending mailbox
              </label>
              <select
                id="mailbox-select"
                value={mailboxId}
                onChange={(e) => setMailboxId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              >
                {mailboxes.map((mb) => (
                  <option key={mb._id} value={mb._id}>
                    {mb.email} ({mb.provider || 'nylas'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-medium text-slate-900">Sequence Steps</h2>
                <p className="text-xs text-slate-500">
                  Template variables: <code>{'{{firstName}}'}</code>,{' '}
                  <code>{'{{lastName}}'}</code>, <code>{'{{company}}'}</code>,{' '}
                  <code>{'{{title}}'}</code>
                </p>
              </div>
              <button
                type="button"
                onClick={addStep}
                className="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Add step
              </button>
            </div>

            {steps.map((step, index) => (
              <div
                key={index}
                className="space-y-3 rounded border border-slate-200 bg-slate-50 p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-800">Step {index + 1}</span>
                  {steps.length > 2 && (
                    <button
                      type="button"
                      onClick={() => removeStep(index)}
                      className="text-xs font-medium text-red-600 hover:underline"
                    >
                      Remove
                    </button>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700">Subject</label>
                    <input
                      type="text"
                      required
                      value={step.subject}
                      onChange={(e) => updateStep(index, 'subject', e.target.value)}
                      placeholder="Quick question, {{firstName}}"
                      className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Delay (minutes)
                    </label>
                    <input
                      type="number"
                      min={0}
                      required
                      value={step.delayMinutes}
                      onChange={(e) => updateStep(index, 'delayMinutes', e.target.value)}
                      className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">Body</label>
                  <textarea
                    rows={4}
                    required
                    value={step.body}
                    onChange={(e) => updateStep(index, 'body', e.target.value)}
                    placeholder="Hi {{firstName}}, saw you lead {{title}} at {{company}}..."
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Creating...' : 'Create draft campaign'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
