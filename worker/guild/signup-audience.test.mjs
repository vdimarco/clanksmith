import assert from "node:assert/strict";
import test from "node:test";
import { TEST_SIGNUP_PATTERNS, isRealSignup, isTestSignup, signupCountText } from "./signup-audience.mjs";

test("a normal outside email is a real signup", () => {
  const member = { email: "new.member@example.com", status: "pending", utmSource: "chatgpt" };
  assert.equal(isTestSignup(member), false);
  assert.equal(isRealSignup(member), true);
});

test("agentmail.to and resend.dev addresses are test signups", () => {
  assert.equal(isTestSignup({ email: "bot@agentmail.to" }), true);
  assert.equal(isTestSignup({ email: "  Box@RESEND.dev " }), true);
  assert.equal(isTestSignup({ email: "bot@mail.agentmail.to" }), false);
  assert.equal(isTestSignup({ email: "bot@notresend.dev" }), false);
});

test("v@ug.hn and any v+ tag at ug.hn are test signups", () => {
  assert.equal(isTestSignup({ email: "v@ug.hn" }), true);
  assert.equal(isTestSignup({ email: "V@UG.HN" }), true);
  assert.equal(isTestSignup({ email: "v+guild@ug.hn" }), true);
  assert.equal(isTestSignup({ email: "v+@ug.hn" }), true);
  assert.equal(isTestSignup({ email: "vaughn@ug.hn" }), false);
  assert.equal(isTestSignup({ email: "other+v@ug.hn" }), false);
  assert.equal(isTestSignup({ email: "v@ug.hn.example" }), false);
});

test("a clanksmith.com address is a test signup", () => {
  assert.equal(isTestSignup({ email: "ops@clanksmith.com" }), true);
  assert.equal(isTestSignup({ email: "ops@mail.clanksmith.com" }), false);
  assert.equal(TEST_SIGNUP_PATTERNS.domains.includes("clanksmith.com"), true);
});

test("utm source signup-test is a test signup from any stored place", () => {
  assert.equal(isTestSignup({ email: "trial@example.com", utmSource: "signup-test" }), true);
  assert.equal(isTestSignup({ email: "trial@example.com", source: "Signup-Test" }), true);
  assert.equal(isTestSignup({ email: "trial@example.com", funnel: { utm: { source: "signup-test" } } }), true);
  assert.equal(isTestSignup({ email: "trial@example.com", acquisition: { source: "signup-test" } }), true);
  assert.equal(isTestSignup({ email: "trial@example.com", utmSource: "signup-test-extra" }), false);
  assert.equal(isTestSignup({ email: "trial@example.com", utmSource: "chatgpt" }), false);
});

test("one matching pattern is enough, and a removed real signup is not real", () => {
  assert.equal(isTestSignup({ email: "ops@clanksmith.com", utmSource: "chatgpt", status: "active" }), true);
  assert.equal(isRealSignup({ email: "left@example.com", status: "removed", utmSource: "newsletter" }), false);
  assert.equal(isTestSignup({ email: "left@example.com", status: "removed" }), false);
  assert.equal(isTestSignup(null), false);
  assert.equal(isTestSignup({}), false);
  assert.equal(isRealSignup({ isTest: true, email: "outside@example.org", status: "active" }), false);
});

test("the count names real signups and how many the default view hides", () => {
  const text = signupCountText([
    { email: "a@example.com", status: "active" },
    { email: "b@example.com", status: "pending" },
    { email: "c@example.com", status: "active" },
    { email: "bot@agentmail.to", status: "active" },
    { email: "left@example.com", status: "removed" },
  ]);
  assert.equal(text, "3 real signups (2 hidden)");
  assert.equal(signupCountText([{ email: "a@example.com", status: "active" }]), "1 real signup (0 hidden)");
  assert.equal(signupCountText([]), "0 real signups (0 hidden)");
});
