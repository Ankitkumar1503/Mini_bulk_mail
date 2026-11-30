import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyReply,
  classifyReplyRules,
  stripHtmlToText,
  stripQuotedText,
} from '../src/services/classifier.js';

const SAMPLES = [
  {
    name: 'interested reply',
    subject: 'Re: Quick intro',
    body: '<p>Sounds good! Please send more info and pricing, happy to schedule a quick call.</p>',
    expected: 'INTERESTED',
  },
  {
    name: 'not interested reply',
    subject: 'Re: Follow up',
    body: '<div>No thanks, we are not interested right now. Please remove me from your list.</div>',
    expected: 'NOT_INTERESTED',
  },
  {
    name: 'out of office reply',
    subject: 'Automatic reply: Out of Office',
    body: '<p>I am currently on leave with limited access to email and will return on Monday.</p>',
    expected: 'OOO_AUTOMATED',
  },
  {
    name: 'other neutral reply',
    subject: 'Re: Question',
    body: '<p>Can you clarify which department you are trying to reach?</p>',
    expected: 'OTHER',
  },
  {
    name: 'unsubscribe request',
    subject: 'Re: Outreach',
    body: 'Please unsubscribe and stop emailing this address.',
    expected: 'NOT_INTERESTED',
  },
];

for (const sample of SAMPLES) {
  test(`classifyReplyRules classifies ${sample.name} as ${sample.expected}`, () => {
    assert.equal(classifyReplyRules(sample.body, sample.subject), sample.expected);
  });
}

test('stripQuotedText ignores quoted original message containing interested keywords', () => {
  const body = [
    '<p>Sorry, wrong person.</p>',
    '<p>On Mon, Nov 30, 2026 at 10:00 AM Rep wrote:</p>',
    '<blockquote>Are you interested in a demo and pricing?</blockquote>',
  ].join('\n');

  assert.equal(stripQuotedText(body), 'Sorry, wrong person.');
  assert.equal(classifyReplyRules(body, 'Re: Demo and pricing?'), 'OTHER');
});

test('stripQuotedText removes -----Original Message----- blocks and > lines', () => {
  const raw = [
    'No thank you',
    '> Please let me know if interested',
    '-----Original Message-----',
    'From: rep@company.com',
    'Would you like to book a time?',
  ].join('\n');

  assert.equal(stripQuotedText(raw), 'No thank you');
  assert.equal(classifyReplyRules(raw), 'NOT_INTERESTED');
});

test('mixed-case "Not Interested" is never classified as INTERESTED', () => {
  assert.equal(classifyReplyRules('NOT INTERESTED at all.'), 'NOT_INTERESTED');
  assert.equal(classifyReplyRules('Yes, very INTERESTED in learning more!'), 'INTERESTED');
});

test('stripHtmlToText converts line breaks and entities cleanly', () => {
  assert.equal(
    stripHtmlToText('<p>Hello &amp; welcome!<br/>Line 2</p>'),
    'Hello & welcome!\nLine 2'
  );
});

test('classifyReply falls back to rule-based result when AI classifier throws', async () => {
  const result = await classifyReply({
    subject: 'Re: Demo',
    body: 'Sounds good, let us schedule a demo.',
    aiClassifier: async () => {
      throw new Error('OpenAI timeout');
    },
  });
  assert.equal(result, 'INTERESTED');
});
