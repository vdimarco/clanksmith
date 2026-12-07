const incoming = new URLSearchParams(location.search);
const board = new URL('https://clanksmith.com/jobs');
for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','oppref']) {
  const value = incoming.get(key);
  if (value) board.searchParams.set(key, value);
}
document.querySelectorAll('[data-jobs]').forEach(link => { link.href = board.href; });

function listedReward(pay) {
  // Only single fixed amounts, pools and caps can contribute to a board total.
  const match = /^(?:up to\s+)?(?:\$([\d,]+(?:\.\d{1,2})?)(?:\s+USD)?|([\d,]+(?:\.\d{1,2})?)\s+(?:USD|USDC))(?:\s+(?:reward pool|posted reward|pool|pot|bounty))?$/i.exec((pay || '').trim());
  if (!match) return null;
  const value = Number((match[1] || match[2]).replaceAll(',', ''));
  return Number.isFinite(value) && value > 0 ? value : null;
}

async function refreshBoardSummary() {
  const response = await fetch('/jobs.json');
  if (!response.ok) return;
  const { jobs } = await response.json();
  if (!Array.isArray(jobs)) return;
  const amounts = jobs.map(job => listedReward(job.pay)).filter(value => value !== null);
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  const listings = jobs.length === 1 ? 'listing' : 'listings';
  const currency = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
  });
  document.getElementById('reward-total').textContent = amounts.length ? currency.format(total) : String(jobs.length);
  document.getElementById('reward-label').textContent = amounts.length
    ? 'in listed rewards across ' + amounts.length + ' of ' + jobs.length + ' open ' + listings
    : 'open ' + listings + ' on the board';
  const browse = document.getElementById('browse-label');
  if (browse) browse.textContent = jobs.length
    ? 'Browse ' + jobs.length + ' open ' + listings : 'Explore the jobs board';
  const updated = document.getElementById('as-of');
  if (updated) updated.textContent = 'Updated from the current Clanksmith board.';
  const guildSummary = document.getElementById('guild-board-summary');
  if (guildSummary && amounts.length) guildSummary.hidden = false;
}

// The dated HTML snapshot remains readable offline and when the feed is unavailable.
if (location.protocol !== 'file:') refreshBoardSummary().catch(() => {});
