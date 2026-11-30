export function renderTemplate(text, vars = {}) {
  if (typeof text !== 'string') {
    return '';
  }

  const safeVars = vars && typeof vars === 'object' ? vars : {};

  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
    if (!Object.hasOwn(safeVars, key)) {
      return '';
    }
    const value = safeVars[key];
    return value === null || value === undefined ? '' : String(value);
  });
}
