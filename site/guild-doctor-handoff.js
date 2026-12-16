export const CONNECT_COMMAND = "npx -y clanksmith-guild-doctor@latest connect";
export const OFFLINE_HELP = "Guild Doctor isn't running. Run `" + CONNECT_COMMAND + "` in a terminal, or open the desktop app, then click again.";
export const LINUX_OFFLINE_HELP = "Run `" + CONNECT_COMMAND + "` or open Guild Doctor.";

export function doctorButtonLabel(phase) {
  if (phase === "trying") return "Trying";
  if (phase === "connected") return "Connected";
  return "Connect Guild Doctor";
}

// probe: loopback /status. launch: clanksmith-guild-doctor:// link.
// Returns when the loopback accepts the token, or when neither answers.
export async function attemptDoctorConnect({ probe, launch, fetchToken, postToken, sleep, tries = 8 }) {
  let app = await probe();
  if (!app && launch) {
    try { launch(); } catch { /* the protocol link can fail closed */ }
    for (let i = 0; i < tries; i += 1) {
      await sleep(400);
      app = await probe();
      if (app) break;
    }
  }
  if (!app) return { state: "offline", help: launch ? OFFLINE_HELP : LINUX_OFFLINE_HELP };
  let token;
  try { token = await fetchToken(); }
  catch (error) {
    return { state: "rejected", message: error?.message || "The Guild did not respond. Try again." };
  }
  if (!token?.token) {
    return { state: "no-token", message: "This sign-in token was already handed off. If Guild Doctor is open, it keeps the token from the first connect." };
  }
  let posted = false;
  try { posted = await postToken(token.token); }
  catch (error) {
    return { state: "rejected", message: error?.message || "Guild Doctor did not accept the sign-in." };
  }
  if (!posted) return { state: "rejected", message: "Guild Doctor did not accept the sign-in." };
  return { state: "connected", message: "Connected" };
}
