export {};
// Runs inside the Job Ops container (heal.sh pipes it in), read only: for one email that asks to
// finish an application (MESSAGE_ID, from finish-mails.ts), the link that does it and the job it
// is about, for auto-apply's look run. The output holds a sign-in link: heal.sh keeps it in an
// owner-only file, passes it on and deletes it; it is never logged.
import { createRequire } from "node:module";

const at = "/app/orchestrator/src/server";
const { runWithRequestContext } = await import(`${at}/infra/request-context.ts`);
const { gmailAccessToken } = await import(`${at}/services/post-application/ingestion/gmail-alerts.ts`);
const { getMessageFull } = await import(`${at}/services/post-application/ingestion/gmail-api.ts`);
const { linksIn } = await import(`${at}/services/post-application/ingestion/verification-mail.ts`);

/** Not the way on: the footer's links, pictures, tracking pixels. */
const NOT_IT = /unsubscribe|privacy|terms|imprint|impressum|legal|cookie|preferences|help|support|faq|\.(png|jpe?g|gif|svg|css|js)\b|track\/open|fonts?\./i;
const THE_WAY_ON = /complete|finish|continue|apply|application|task|verify|confirm|auth|log ?in|sign ?in/i;
const siteOf = (host: string) => host.toLowerCase().split(".").slice(-2).join(".");

const Database = createRequire("/app/orchestrator/package.json")("better-sqlite3");
const db = new Database(`${process.env.DATA_DIR ?? "/app/data"}/jobs.db`, { readonly: true });
const user = process.env.HEAL_USER ?? "";
const mail = db
  .prepare("select tenant_id tenant, external_message_id gmailId, from_domain domain, subject, matched_job_id jobId from post_application_messages where id = ? and user_id = ?")
  .get(process.env.MESSAGE_ID ?? "", user) as { tenant: string; gmailId: string; domain: string; subject: string; jobId: string | null } | undefined;
if (!mail) throw new Error("No such email");
// Unmatched (Job Ops matches only jobs marked Applied, and a held one isn't): the job of the company
// the subject names, else of the one the sender's site is named after (americanexpress.com:
// American Express); of those, the one whose title the subject names, else the latest.
const ofCompany = (where: string, value: string) =>
  db
    .prepare(`select id, title from jobs where user_id = ? and status <> 'expired' and length(employer) >= 3 and ${where} order by applied_at is null, updated_at desc limit 20`)
    .all(user, value) as { id: string; title: string }[];
const siteName = siteOf(mail.domain).split(".")[0] ?? "";
const named = ofCompany("instr(lower(?), lower(employer)) > 0", mail.subject);
const jobs = named.length ? named : siteName.length >= 4 ? ofCompany("instr(replace(lower(employer), ' ', ''), ?) > 0", siteName) : [];
const jobId = mail.jobId ?? (jobs.find((j) => j.title && mail.subject.toLowerCase().includes(j.title.toLowerCase())) ?? jobs[0])?.id ?? null;
db.close();

const link = await runWithRequestContext({ tenantId: mail.tenant, userId: user }, async () => {
  const full = await getMessageFull(await gmailAccessToken("default"), mail.gmailId);
  const links = [...new Set(linksIn(full.payload) as string[])].filter((l) => {
    try {
      const url = new URL(l);
      return url.protocol === "https:" && siteOf(url.hostname) === siteOf(mail.domain) && !NOT_IT.test(l);
    } catch {
      return false;
    }
  });
  return links.find((l) => THE_WAY_ON.test(new URL(l).pathname)) ?? links[0] ?? null;
});
// No process.exit(): it would cut the output short.
process.stdout.write(`HEAL${JSON.stringify({ jobId, link })}\n`);
