import config from '../config.js';

const VALID_CLASSES = new Set(['INTERESTED', 'NOT_INTERESTED', 'OOO_AUTOMATED', 'OTHER']);

const OOO_PATTERNS = [
  /\bout of (?:the )?office\b/i,
  /\bautomatic reply\b/i,
  /\bauto[-\s]?reply\b/i,
  /\bauto[-\s]?submitted\b/i,
  /\bon (?:annual |parental |sick )?leave\b/i,
  /\bon vacation\b/i,
  /\blimited access to email\b/i,
  /\baway from (?:my |the )?(?:desk|office)\b/i,
  /\bi will return on\b/i,
];

const NOT_INTERESTED_PATTERNS = [
  /\bnot interested\b/i,
  /\bno longer interested\b/i,
  /\bremove me\b/i,
  /\bunsubscribe\b/i,
  /\bstop emailing\b/i,
  /\bstop contacting\b/i,
  /\bno,?\s*thanks\b/i,
  /\bno thank you\b/i,
  /\bdon['’]t contact\b/i,
  /\bdo not contact\b/i,
  /\btake me off\b/i,
  /\bopt out\b/i,
];

const INTERESTED_PATTERNS = [
  /\binterested\b/i,
  /\bsounds good\b/i,
  /\blet['’]s talk\b/i,
  /\blets talk\b/i,
  /\bquick call\b/i,
  /\bschedule\b/i,
  /\bsend more info\b/i,
  /\bmore information\b/i,
  /\bpricing\b/i,
  /\bdemo\b/i,
  /\bbook a time\b/i,
];

export function stripHtmlToText(input) {
  if (typeof input !== 'string') {
    return '';
  }

  return input
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function stripQuotedText(text) {
  const plain = stripHtmlToText(text);
  if (!plain) {
    return '';
  }

  const lines = plain.split(/\r?\n/);
  const kept = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^>/.test(trimmed)) {
      continue;
    }

    if (/^on\s.+wrote:\s*$/i.test(trimmed)) {
      break;
    }

    if (
      /^on\s.+/i.test(trimmed) &&
      i + 1 < lines.length &&
      /wrote:\s*$/i.test(lines[i + 1].trim())
    ) {
      break;
    }

    if (/^-{2,}\s*original message\s*-{2,}$/i.test(trimmed)) {
      break;
    }

    if (/^_{5,}$/.test(trimmed)) {
      break;
    }

    kept.push(line);
  }

  return kept.join('\n').trim();
}

export function classifyReplyRules(body, subject = '') {
  const cleanedBody = stripQuotedText(body);
  const subjectText = typeof subject === 'string' ? subject.trim() : '';
  const oooSearchText = `${subjectText}\n${cleanedBody}`.trim();

  if (OOO_PATTERNS.some((pattern) => pattern.test(oooSearchText))) {
    return 'OOO_AUTOMATED';
  }

  if (NOT_INTERESTED_PATTERNS.some((pattern) => pattern.test(cleanedBody))) {
    return 'NOT_INTERESTED';
  }

  if (INTERESTED_PATTERNS.some((pattern) => pattern.test(cleanedBody))) {
    return 'INTERESTED';
  }

  return 'OTHER';
}

async function classifyWithOpenAI({ subject, body }) {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.openaiModel || 'gpt-4o-mini',
      temperature: 0,
      max_tokens: 16,
      messages: [
        {
          role: 'system',
          content:
            'Classify the email reply into exactly one label: INTERESTED, NOT_INTERESTED, OOO_AUTOMATED, or OTHER. Respond with only the label.',
        },
        {
          role: 'user',
          content: `Subject: ${subject}\n\n${body}`,
        },
      ],
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error(`OpenAI classification failed with status ${response.status}`);
  }

  const data = await response.json();
  const label = String(data?.choices?.[0]?.message?.content || '')
    .trim()
    .toUpperCase();

  if (!VALID_CLASSES.has(label)) {
    throw new Error('OpenAI returned invalid classification label');
  }

  return label;
}

export async function classifyReply({ subject = '', body = '', aiClassifier } = {}) {
  const cleanedBody = stripQuotedText(body);
  const fallback = classifyReplyRules(cleanedBody, subject);

  const runAi = aiClassifier || (config.openaiApiKey ? classifyWithOpenAI : null);
  if (!runAi) {
    return fallback;
  }

  try {
    const label = await runAi({ subject, body: cleanedBody });
    return VALID_CLASSES.has(label) ? label : fallback;
  } catch {
    return fallback;
  }
}
