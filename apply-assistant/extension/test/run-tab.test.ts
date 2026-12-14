import { expect, it, vi } from "vitest";

const page = { emulateFocusedPage: vi.fn(async () => undefined) };
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({ pages: async () => [page] }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
const { attachTab } = await import("../src/fill/run-tab");

it("a tab that isn't in front is kept drawn before its form is touched (a click in one waited 20 s and more)", async () => {
  const attach = vi.fn(async () => {
    expect(page.emulateFocusedPage).toHaveBeenCalledWith(true);
    return null;
  });
  await attachTab(1, attach);
  expect(attach).toHaveBeenCalledOnce();
  page.emulateFocusedPage.mockRejectedValueOnce(new Error("not supported"));
  await expect(attachTab(1, async () => null)).resolves.toMatchObject({ page });
});
