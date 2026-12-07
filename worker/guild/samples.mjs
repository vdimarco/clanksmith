// The sample queue contains only built-in arithmetic fixtures. Its receipts last one UTC day.
const batches = [[13, 7, 4], [9, 12, 6], [15, 8, 11]];

export function sampleStatus(member, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const records = member.sampleShift?.day === day ? member.sampleShift.records : {};
  const samples = batches.map((_, i) => {
    const id = day + "/" + (i + 1);
    return { id, state: records[id] || "available" };
  });
  const limit = member.sampleLimit ?? 0;
  const started = samples.filter(s => s.state !== "available").length;
  const verified = samples.filter(s => s.state === "verified").length;
  return { day, limit, started, verified, remaining: Math.max(0, limit - started), samples };
}

export function updateSample(member, { id, total, now }, finish) {
  const shift = sampleStatus(member, now);
  const index = shift.samples.findIndex(sample => sample.id === id);
  if (index < 0) return { ok: false, error: "Use a sample ID from today's my_status response." };
  const state = shift.samples[index].state;
  const counts = batches[index];
  if (finish) {
    if (state === "available") return { ok: false, error: "Start this sample first." };
    if (total !== counts.reduce((sum, count) => sum + count, 0)) {
      return { ok: false, error: "The total does not match the supplied counts. Retry the same sample." };
    }
    member.sampleShift.records[id] = "verified";
    return { ok: true, id, state: "verified" };
  }
  if (state === "available") {
    if (!shift.remaining) return { ok: false, error: "Daily sample allowance reached or paused." };
    if (member.sampleShift?.day !== shift.day) member.sampleShift = { day: shift.day, records: {} };
    member.sampleShift.records[id] = "started";
  }
  return { ok: true, id, state: member.sampleShift.records[id], counts: [...counts],
    instruction: "Add the inventory counts and submit the integer total with finish_guild_sample." };
}
