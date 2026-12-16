// Who counts as a test or internal signup on the owner desk.
// Display only. Edit this list. Nothing here is written back to a member.
export const TEST_SIGNUP_PATTERNS = {
  domains: [
    "agentmail.to",
    "resend.dev",
    "clanksmith.com",
  ],
  emails: [
    "v@ug.hn",
  ],
  // Local part is exactly this value plus a "+" tag, including an empty tag.
  plusLocals: [
    { local: "v", domain: "ug.hn" },
  ],
  utmSources: [
    "signup-test",
  ],
};

function normalized(value) {
  return String(value ?? "").trim().toLowerCase();
}

function emailOf(member) {
  const email = normalized(member?.email);
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return null;
  return { email, local: email.slice(0, at), domain: email.slice(at + 1) };
}

function utmSources(member) {
  return [
    member?.utmSource,
    member?.source,
    member?.utm?.source,
    member?.funnel?.utm?.source,
    member?.acquisition?.source,
  ].map(normalized).filter(Boolean);
}

export function isTestSignup(member) {
  if (!member || typeof member !== "object") return false;
  if (member.isTest === true) return true;
  const email = emailOf(member);
  if (email) {
    if (TEST_SIGNUP_PATTERNS.domains.includes(email.domain)) return true;
    if (TEST_SIGNUP_PATTERNS.emails.includes(email.email)) return true;
    const plus = email.local.indexOf("+");
    if (plus > 0) {
      const local = email.local.slice(0, plus);
      if (TEST_SIGNUP_PATTERNS.plusLocals.some((rule) => rule.local === local && rule.domain === email.domain)) return true;
    }
  }
  const blocked = new Set(TEST_SIGNUP_PATTERNS.utmSources.map(normalized));
  return utmSources(member).some((source) => blocked.has(source));
}

// The owner reports and cumulative notifications must count the same people.
// Keep this filter separate from consent handling and stored payment records.
export function isReportingTest(member) {
  return Boolean(member?.previewOnly || member?.funnel?.test || isTestSignup(member) ||
    normalized(member?.handle) === "clanksmith_qa");
}

export function isRealSignup(member) {
  return Boolean(member) && !isTestSignup(member) && normalized(member.status) !== "removed";
}

export function signupCountText(members) {
  const rows = Array.isArray(members) ? members : [];
  const real = rows.filter(isRealSignup).length;
  const hidden = rows.length - real;
  const noun = real === 1 ? "real signup" : "real signups";
  return `${real} ${noun} (${hidden} hidden)`;
}
