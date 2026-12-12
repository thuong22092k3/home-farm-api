function normalize(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd');
}

export function matchesListSearch(query: unknown, ...fields: unknown[]) {
  const term = typeof query === 'string' ? normalize(query.trim()) : '';
  if (!term) return true;
  const values = normalize(fields.filter((field) => typeof field === 'string').join(' '));
  return term.split(/\s+/u).every((word) => values.includes(word));
}
