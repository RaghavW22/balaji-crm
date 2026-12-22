const normalized = value => typeof value === 'string'
  ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') : '';

export function confirmedMatches(rows, enquiries, catalog) {
  if (!Array.isArray(rows) || rows.length !== enquiries.length ||
      rows.some((row, i) => row?.enquiredItem !== enquiries[i])) return [];

  const results = new Map();
  for (const row of rows) {
    const { matchedIndex, requestedType, catalogType, sameFunction, compatibleVariant, matchesPrimary } = row;
    if (!Number.isInteger(matchedIndex) || !catalog[matchedIndex]?.name) continue;
    if (sameFunction !== true || compatibleVariant !== true || matchesPrimary !== true) continue;
    if (!normalized(requestedType) || normalized(requestedType) !== normalized(catalogType)) continue;
    if (!results.has(matchedIndex)) {
      results.set(matchedIndex, { catalogProduct: catalog[matchedIndex], enquiredItem: row.enquiredItem });
    }
  }
  return [...results.values()];
}
