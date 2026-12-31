// Focused tests alone cannot attest to observed application behavior.
// Distinguish an explicit requirement from a request for a plan or steps.
export const focusedChecks = "focused-v1";
const action = /\breproduce (?:(?:the |this )?(?:problem|issue|bug|failure|symptom|behavior) )?(?:locally|in the app|on (?:a |an )?(?:device|iphone|android|ios))\b/i;
const requirement = /\b(?:must|requires?|required|provide|include|record|show|demonstrate) (?:an? |the )?(?:actual |executed |observed )?(?:local |on-device |end-to-end )?reproduction\b/i;
const missing = /\b(?:does not reproduce|did not reproduce|not reproduced|reproduction (?:is )?(?:missing|unverified|unconfirmed)|(?:local|actual|executed|observed|required|on-device) reproduction|no (?:local )?reproduction|no test run or observed result)\b/i;

function instructions(value, limit) {
  if (typeof value !== "string") return "";
  return value.slice(0, limit).replace(/\s+/g, " ")
    .replace(/\b(?:do not|must not|never|don't|don’t|no need to|without) (?:reproduce|require|provide|include|record|show|demonstrate)\b(?: (?:an? |the )?(?:local |actual |observed )?reproduction\b)?/gi, "")
    .replace(/\bno (?:local |actual |observed )?reproduction (?:is )?(?:required|needed)\b/gi, "")
    .replace(/\b(?:local |actual |observed )?reproduction (?:steps?|plans?|instructions?|(?:is )?(?:optional|not required|not needed))\b/gi, "");
}

export function requiresReproduction(brief, feedback = "") {
  const task = instructions(brief, 12000);
  const note = instructions(feedback, 2000);
  const required = text => action.test(text) || requirement.test(text) || /\breproduction (?:is )?required\b/i.test(text);
  return required(task) || required(note) || missing.test(note);
}
