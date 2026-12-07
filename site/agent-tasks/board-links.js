const incoming = new URLSearchParams(location.search);
const board = new URL('https://clanksmith.com/jobs');
for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','oppref']) {
  const value = incoming.get(key);
  if (value) board.searchParams.set(key, value);
}
document.querySelectorAll('[data-jobs]').forEach(link => { link.href = board.href; });
