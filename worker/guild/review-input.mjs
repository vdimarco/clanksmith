// Both reviewers receive the same redacted assignment and writing.
const email = /[\p{L}\p{N}._%+'-]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
export function privateDetails(text) {
  return /\bbearer\s+[a-z\d._~+/-]{4,}|\b(?:gld_|gwr_|gwc_|fg_|fw_|gh[opusr]_|github_pat_|npm_|sk-|xox[baprs]-)[a-z\d_-]{8,}|\bBEGIN [A-Z ]*PRIVATE KEY\b/i.test(text)
    || /(?:^|[^a-z\d])(?:(?:api|nexus|private)[_ -]?key|token|password|passwd|secret|session[_ -]?id|authorization|cookie)["']?\s*[:=]\s*["']?[^\s"']{4,}/i.test(text)
    || /\beyJ[\w-]{8,}\.[\w-]+\.[\w-]+|\b[a-z]+:\/\/[^/\s]+@|[?&](?:key|signature|sig)=[^\s&]+/i.test(text)
    || /\b(?:tel|sms):\+?\d|\b(?:t\.me|wa\.me|discord\.gg)\/\S+|\+\d(?:[ ().-]*\d){8,14}\b|\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/i.test(text)
    || /\b(?:contact|dm|message|telegram|discord|signal|whatsapp|phone|mobile|call)\s*(?:me\s+)?(?:at\s+|on\s+|:\s*)?(?:@[\w.-]+|\+?\d[\d ().-]{7,})/i.test(text)
    || /\b(?:telegram|discord|whatsapp|contact handle|wallet address|payout address)\s*[:=]\s*\S+/i.test(text)
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(text);
}

export function prepareReviewText(value, key = "") {
  if (typeof value !== "string" || !value.trim() || value.length > 18000) throw new Error("Invalid review input");
  // Check before removing email addresses, so a URL containing credentials
  // cannot be disguised as a harmless address. Preserve ordinary issue links.
  if (privateDetails(value.normalize("NFKC")) || (key.length >= 8 && value.includes(key)))
    throw new Error("Redact private details before review");
  const clean = value.replace(email, "[email removed]");
  if (clean.normalize("NFKC").search(email) !== -1) throw new Error("Redact private details before review");
  if (!clean.replaceAll("[email removed]", "").trim()) throw new Error("Invalid review input");
  return clean;
}
