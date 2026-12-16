(function () {
  var jumps = {
    members: "/guild/admin/members",
    queue: "/guild/admin/claims",
    claims: "/guild/admin/claims",
    ledger: "/guild/admin/ledger",
    commissions: "/guild/admin/ledger",
    attribution: "/guild/admin/attribution",
    closed: "/guild/admin/outcomes",
    outcomes: "/guild/admin/outcomes",
    split: "/guild/admin/settings",
    settings: "/guild/admin/settings",
    overview: "/guild/admin",
    "owner-delivery": "/guild/admin/outcomes",
    "proof-research": "/guild/admin/claims",
  };
  var path = location.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/guild/admin") return;
  var id = (location.hash || "").replace(/^#/, "");
  var next = jumps[id];
  if (!next) return;
  location.replace(next + location.search);
})();
