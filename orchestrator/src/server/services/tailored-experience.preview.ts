/**
 * Fork, run by hand: per-job experience bullets for a few jobs, printed as JSON; nothing is
 * saved. `npx tsx src/server/services/tailored-experience.preview.ts <userId> <jobId>...`
 */
import { runWithRequestContext } from "@infra/request-context";
import * as jobsRepo from "@server/repositories/jobs";
import { getProfile } from "./profile";
import { baseRoles, generateTailoredExperience } from "./tailored-experience";
import { loadWorkNotes } from "./work-notes";

const [userId, ...jobIds] = process.argv.slice(2);
if (!userId || !jobIds.length) {
  process.stderr.write("usage: <userId> <jobId>...\n");
  process.exit(2);
}

await runWithRequestContext(
  { tenantId: "tenant_default", userId },
  async () => {
    const profile = await getProfile();
    const notes = loadWorkNotes(userId);
    const roles = baseRoles(profile);
    const out = [];
    for (const jobId of jobIds) {
      const job = await jobsRepo.getJobById(jobId);
      if (!job) continue;
      const result = await generateTailoredExperience(
        job.jobDescription || "",
        profile,
        notes,
      );
      out.push({
        jobId,
        title: job.title,
        employer: job.employer,
        roles: roles.map((role) => ({
          company: role.company,
          before: role.bullets,
          after: result?.experience[role.id] ?? null,
        })),
        dropped: result?.dropped ?? [],
      });
    }
    process.stdout.write(
      `${JSON.stringify({ notes: notes.map((n) => n.name), out }, null, 2)}\n`,
    );
  },
);
process.exit(0);
