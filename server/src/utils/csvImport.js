import { parse } from 'csv-parse/sync';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseProspectsCsv(buffer, campaignId) {
  const rawText = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (!rawText.trim()) {
    return { total: 0, validDocs: [], invalid: [] };
  }

  let records;
  try {
    records = parse(rawText, {
      columns: (headers) => headers.map((h) => String(h).trim()),
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });
  } catch (err) {
    const parseErr = new Error(`Invalid CSV format: ${err.message}`);
    parseErr.status = 400;
    throw parseErr;
  }

  const validDocs = [];
  const invalid = [];

  for (let i = 0; i < records.length; i += 1) {
    const rowNumber = i + 2;
    const row = records[i] || {};

    const firstName = typeof row.firstName === 'string' ? row.firstName.trim() : '';
    const lastName = typeof row.lastName === 'string' ? row.lastName.trim() : '';
    const rawEmail = typeof row.email === 'string' ? row.email.trim() : '';
    const email = rawEmail.toLowerCase();
    const company = typeof row.company === 'string' ? row.company.trim() : '';
    const title = typeof row.title === 'string' ? row.title.trim() : '';

    if (!firstName) {
      invalid.push({ row: rowNumber, reason: 'Missing firstName' });
      continue;
    }

    if (!email || !EMAIL_REGEX.test(email)) {
      invalid.push({ row: rowNumber, reason: 'Invalid email' });
      continue;
    }

    if (rawEmail.toUpperCase().includes('REPLACE_WITH') || email.endsWith('@example.com')) {
      invalid.push({ row: rowNumber, reason: 'Placeholder email rejected' });
      continue;
    }

    validDocs.push({
      campaignId,
      firstName,
      lastName,
      email,
      company,
      title,
    });
  }

  return {
    total: records.length,
    validDocs,
    invalid,
  };
}
