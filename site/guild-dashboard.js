// Render every claim at the server so receipts still work without scripting.
// On large histories, reveal the specific page before following a receipt.
const history = document.querySelector("#work-history");
const controls = history.querySelector(".filters");
const buttons = [...controls.querySelectorAll("[data-filter]")];
const items = [...history.querySelectorAll(".work-item")];
const empty = document.getElementById("work-empty");
const more = document.getElementById("show-more");
const page = 6;
const none = {
  active: "No active assignments.",
  review: "Nothing is in review.",
  closed: "No closed assignments yet.",
  all: empty.textContent,
};
let filter = "all";
let limit = page;

function display() {
  for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  let count = 0;
  for (const item of items) {
    const matches = filter === "all" || item.dataset.group === filter;
    item.hidden = !matches || ++count > limit;
  }
  empty.hidden = count > 0;
  empty.textContent = none[filter];
  more.hidden = count <= limit;
  more.textContent = "Show " + Math.min(page, count - limit) + " more";
}

for (const button of buttons) button.addEventListener("click", () => {
  filter = button.dataset.filter;
  limit = page;
  if (location.hash) window.history.replaceState(null, "", location.pathname + location.search);
  display();
});
more.addEventListener("click", () => {
  const first = items.find(item => item.hidden && (filter === "all" || item.dataset.group === filter));
  limit += page;
  display();
  first?.querySelector("summary").focus();
});
function followReceipt() {
  const id = location.hash.slice(1);
  const target = document.getElementById(id);
  if (id === "in-review" || id === "open-claims" || id === "rejected") {
    filter = id === "in-review" ? "review" : id === "open-claims" ? "active" : "closed";
    limit = page;
    display();
    history.scrollIntoView({ block: "start" });
    return;
  }
  if (id.startsWith("claim-") && items.includes(target)) {
    filter = "all";
    limit = Math.max(page, items.indexOf(target) + 1);
    display();
    target.open = true;
    target.querySelector("summary").focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  } else if (target?.closest("details")) {
    target.closest("details").open = true;
    target.scrollIntoView({ block: "start" });
  }
}
controls.hidden = false;
display();
window.addEventListener("hashchange", followReceipt);
followReceipt();
