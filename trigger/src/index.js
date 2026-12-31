// Starts the workflows of this repository at the times of timetable.js, since GitHub's own schedule starts many of
// them hours late or not at all. It runs every minute.
// GITHUB_TOKEN is a fine-grained token of this repository with "Actions: Read and write".
import { due } from "./timetable.js";

async function start({ workflow, inputs }, token) {
  const response = await fetch(
    `https://api.github.com/repos/erfnzdeh/ika-archive/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "ika-poll-trigger",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref: "main", inputs }),
    },
  );
  if (!response.ok) throw new Error(`${workflow}: HTTP ${response.status} ${await response.text()}`);
  await response.body?.cancel();
}

export default {
  async scheduled(controller, env) {
    const jobs = due(new Date(controller.scheduledTime));
    if (!jobs.length) return;
    if (!env.GITHUB_TOKEN) throw new Error("the GITHUB_TOKEN secret is not set");
    // A job that is due once a day or a month gets a second chance.
    const once = (job) => start(job, env.GITHUB_TOKEN);
    const results = await Promise.allSettled(jobs.map((job) => once(job).catch(() => once(job))));
    const failed = results.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message);
    console.log(`started ${jobs.length - failed.length} of ${jobs.length}`);
    // Failing the run is what shows it in Cloudflare.
    if (failed.length) throw new Error(failed.join("\n"));
  },
};
