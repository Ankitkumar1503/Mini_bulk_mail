import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyReplyRules } from '../src/services/classifier.js';

const FIXTURE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/sample_classify_replies.json'
);

test('classifier matches all samples in test/fixtures/sample_classify_replies.json', async (t) => {
  let raw;
  try {
    raw = await fs.readFile(FIXTURE_PATH, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      t.skip('Fixture file test/fixtures/sample_classify_replies.json not found; skipping fixture test');
      return;
    }
    throw err;
  }

  const parsed = JSON.parse(raw);
  const samples = Array.isArray(parsed) ? parsed : parsed?.samples;
  assert.ok(Array.isArray(samples), 'Fixture JSON must be an array or { samples: [...] }');

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    const expected = sample.expected ?? sample.classification ?? sample.label;
    const actual = classifyReplyRules(sample.body || '', sample.subject || '');
    assert.equal(
      actual,
      expected,
      `Sample #${i + 1} (${sample.name || sample.subject || 'unnamed'}) expected ${expected}, got ${actual}`
    );
  }
});
