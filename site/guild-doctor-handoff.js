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
