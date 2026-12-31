// When the Worker starts which workflow. Times are UTC; Tehran is 3:30 ahead.
const SUNDAY = 0;

/** The workflows to start in the minute of `date`: [{ workflow, inputs }]. */
export function due(date) {
  const minute = date.getUTCMinutes();
  const at = (hour, min) => date.getUTCHours() === hour && minute === min;
  const jobs = [];
  const start = (workflow, inputs) => jobs.push({ workflow, inputs });

  if (minute % 10 === 0) start("poll.yml");
  if (minute === 27) start("watch.yml");
  if (at(20, 45)) start("daily.yml"); // 00:15 in Tehran
  if (at(4, 40) || at(10, 40)) start("aircraft.yml"); // adsb.lol publishes a day around 03:30
  if (date.getUTCDay() === SUNDAY && at(21, 30)) start("backup.yml", { target: "weekly" }); // Monday 01:00 in Tehran
  if (date.getUTCDate() === 1 && at(22, 30)) start("backup.yml", { target: "zenodo" }); // the 2nd at 02:00 in Tehran
  return jobs;
}
