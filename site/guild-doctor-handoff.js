export const CONNECT_COMMAND = "npx -y clanksmith-guild-doctor@latest connect";
export const OFFLINE_HELP = "This browser couldn’t reach Guild Doctor. Open the app or run the terminal command below, then try again.";

export function doctorButtonLabel(phase) {
  if (phase === "trying") return "Trying";
  if (phase === "connected") return "Connected";
  return "Connect Guild Doctor";
}

// Only an account-specific check can establish that the right member is connected.
// Older desktop builds acknowledge storage before checking in with the Guild.
export async function attemptDoctorConnect({ accountId, probe, fetchToken, postToken, replace = false }) {
  if (!accountId) return { state: "rejected", message: "Refresh this page to confirm your Guild account." };
  const app = await probe();
  if (!app?.ok) return { state: "offline", help: OFFLINE_HELP };
  if (app.signedIn && !replace) {
    if (app.accountId === accountId) return { state: "connected" };
    return {
      state: "confirm",
      message: app.accountId
        ? "Guild Doctor is connected to another account. Switching will disconnect that account on this computer."
        : "This version of Guild Doctor cannot identify its current account. Reconnecting will replace its saved sign-in.",
    };
  }
  const data = await fetchToken();
  if (!data?.token || data.accountId !== accountId) {
    return { state: "rejected", message: "Your Guild sign-in changed. Refresh this page before reconnecting." };
  }
  const result = await postToken(data.token);
  if (result?.ok && result.signedIn === true && result.accountId === accountId) return { state: "connected" };
  if (result?.ok && !result.accountId && result.signedIn === undefined) return { state: "verifying" };
  return { state: "rejected", message: result?.error || "Guild Doctor could not verify this account. Try connecting again." };
}

// The URL identifies a launch. Only Doctor on this computer supplies the
// proposed worker and agent. Recheck the complete proposal at consent time.
export function doctorSetupId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : "";
}

export function doctorSetup(app, id, previous) {
  const setup = app?.setup;
  if (!app?.ok || !doctorSetupId(id) || setup?.id !== id ||
      !["codex", "claude"].includes(setup.agent) ||
      typeof setup.connection !== "string" || !/^gwc_[0-9a-f]{64}$/.test(setup.connection)) return null;
  if (previous && (previous.connection !== setup.connection || previous.agent !== setup.agent)) return null;
  return setup;
}

export function setupConflict(state, setup) {
  if (state.workerPaired && state.workerPairingId !== setup.connection.slice(-8))
    return "A different worker is already paired. Use manual setup to review a replacement.";
  if (state.workLimit !== 0)
    return "Your work allowance is active. Pause automatic starts in the Guild desk before trying again.";
  return "";
}
