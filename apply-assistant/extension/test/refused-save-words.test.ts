import { expect, it } from "vitest";
import { refusalText, watchPage } from "../src/fill/run-trace";

/** Oracle refused every education entry (400) and only the number was kept, so nobody knew why. */
function page() {
  const on = new Map<string, (x: unknown) => void>();
  return { on: (name: string, fn: (x: unknown) => void) => void on.set(name, fn), off: () => undefined, url: () => "https://x.fa.site.example/apply", mainFrame: () => null, fire: (name: string, x: unknown) => on.get(name)?.(x) };
}
const response = (url: string, method: string) => ({
  status: () => 400,
  url: () => url,
  text: async () => '{"detail":"DegreeName isn\'t valid for testy@example.com"}',
  request: () => ({ method: () => method, resourceType: () => "xhr", postData: () => '{"DegreeName":"secret value","Major":"x"}' }),
});

it("a save the site refused is kept with its words and the names sent, never the values", async () => {
  const events: { message: string; data: unknown }[] = [];
  const p = page();
  watchPage(p as never, { event: (_k: string, message: string, o: { data: unknown }) => events.push({ message, data: o.data }) } as never);
  p.fire("response", response("https://x.fa.site.example/education", "POST"));
  p.fire("response", response("https://ads.other.example.org/track", "POST"));
  await new Promise((r) => setTimeout(r, 20));
  const own = events.find((e) => e.message.includes("/education"));
  expect(own?.message).toContain("DegreeName isn't valid for [email]");
  expect(own?.data).toMatchObject({ sent: ["DegreeName", "Major"] });
  expect(JSON.stringify(events)).not.toMatch(/secret value|testy@/);
  expect(events.find((e) => e.message.includes("/track"))?.message).toMatch(/→ 400$/);
});

it("hides numbers and tokens", () => {
  expect(refusalText(`<b>Bad</b> +91 98765 43210 ${"a1".repeat(20)} ok`)).toBe("Bad [number] [token] ok");
});
