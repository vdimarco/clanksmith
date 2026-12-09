// Eastern Time for member-facing clocks. Daily limits stay on UTC.

export function formatDue(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(n));
  const get = (type) => parts.find((part) => part.type === type)?.value || "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return get("year") + "-" + get("month") + "-" + get("day") + " " + hour + ":" + get("minute") + " ET";
}
