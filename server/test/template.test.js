import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate } from '../src/utils/template.js';

test('renderTemplate replaces known placeholders and trims placeholder whitespace', () => {
  const result = renderTemplate('Hi {{firstName}}, welcome to {{ company }}!', {
    firstName: 'Ada',
    company: 'Analytical Engines',
  });
  assert.equal(result, 'Hi Ada, welcome to Analytical Engines!');
});

test('renderTemplate replaces missing or nullish variables with empty string and ignores prototype keys', () => {
  const result = renderTemplate('Hi {{firstName}} {{lastName}} ({{toString}})', {
    firstName: 'Ada',
    lastName: null,
  });
  assert.equal(result, 'Hi Ada  ()');
});

test('renderTemplate does not execute expressions inside braces', () => {
  const result = renderTemplate('Value: {{process.exit(1)}} and {{1 + 1}}', {});
  assert.equal(result, 'Value: {{process.exit(1)}} and {{1 + 1}}');
});
