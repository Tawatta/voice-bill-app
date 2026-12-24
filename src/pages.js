/* Reads a long list page by page until it ends, so a total never stops at the first page without saying so.
   fetchPage(after, n) returns up to n records that come after `after` (null = from the start). */
export async function allPages(fetchPage, n = 1000) {
  const out = [];
  for (let after = null; ;) {
    const page = await fetchPage(after, n);
    out.push(...page);
    if (page.length < n) return out;
    after = page[page.length - 1];
  }
}
