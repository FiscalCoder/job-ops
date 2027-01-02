// "On your phone": jobs the server's browser can't send, each opened by a tap. In the phone's Firefox the
// script (extension/src/phone/) remembers the job you tapped and fills its form. Text only, no HTML.

const GROUPS = [
  ["account", "Your own account", "Google, Microsoft, Apple and IBM: sign in there, open the form, then tap Fill this page on each page."],
  ["captcha", "A captcha", "Lever and Ashby fill themselves here; on others tap Fill this page. You solve the captcha and press Submit."],
  ["stuck", "Got stuck", "Open the form and tap Fill this page on each page: what was worked out before is used again. You do the part it got stuck on."],
];
const ACCOUNT = /Not a site to have an account on|(google|microsoft|apple|ibm)\.com wants a sign-in|requires signing in|sign-in modal offers only/i;
const CAPTCHA = /captcha|security check/i;
const STUCK = /needs you|^Unsure about|^The page says|^The site refused|^No Next or Submit|^Next didn't move|can't be clicked|^This page started over|^It took longer/i;

/** Which group a job belongs in; null: not one for the phone (closed, a dead link, not tried yet, sent). */
export function phoneGroup(attempt) {
  if (!attempt) return null;
  // Refused at Submit by a captcha: saved as unconfirmed, and never sent.
  if (CAPTCHA.test(attempt.reason)) return attempt.status === "held" || attempt.status === "unconfirmed" ? "captcha" : null;
  if (attempt.status !== "held") return null;
  if (ACCOUNT.test(attempt.reason)) return "account";
  return STUCK.test(attempt.reason) ? "stuck" : null;
}

export function createPhoneList({ api, el }) {
  return async function loadPhoneList(box) {
    const [jobs, attempts] = await Promise.all([api("/queue"), api("/attempts")]);
    const byJob = new Map(attempts.map((a) => [a.jobId, a]));
    const rowOf = (job) => {
      const link = job.target.postingUrl ?? job.applicationLink ?? job.jobUrl;
      return el(
        "p",
        {},
        /^https:/.test(link ?? "")
          ? el("a", { href: link, "data-phone-job": job.jobId, "data-name": `${job.employer}: ${job.title}` }, `${job.employer}: ${job.title}`)
          : `${job.employer}: ${job.title}`,
        el("span", { class: "muted" }, ` ${job.score ?? ""} · ${byJob.get(job.jobId).reason.slice(0, 120)}`),
      );
    };
    const parts = GROUPS.flatMap(([group, title, how]) => {
      const here = jobs.filter((j) => phoneGroup(byJob.get(j.jobId)) === group).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      return here.length ? [el("h3", {}, `${title} (${here.length})`), el("p", { class: "muted" }, how), ...here.map(rowOf)] : [];
    });
    box.replaceChildren(...(parts.length ? parts : [el("p", { class: "empty" }, "Nothing waits for your phone.")]));
  };
}
