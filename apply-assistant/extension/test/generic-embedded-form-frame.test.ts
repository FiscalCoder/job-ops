import { describe, expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

/**
 * A careers portal that embeds its application in a frame (an iCIMS portal: the sign-in asking
 * for an email in the frame) and has its own job alerts box, an off-screen check field and a
 * cookie panel's hidden boxes around it. The navigator took the page as the form for the frame,
 * but the run read the page itself (it has the most fields), filled the alerts box and held on
 * "No Next or Submit button found". The frame that reads as the application is read instead.
 */

type Fake = { detached: boolean; fields: number; form: boolean; widgetsOnly?: boolean; name: string };

function pageOf(main: Fake, ...children: Fake[]) {
  const frame = (f: Fake) => ({
    name: f.name,
    detached: f.detached,
    $$eval: async () => f.fields,
    evaluate: async () => ({ form: f.form, widgetsOnly: f.widgetsOnly ?? false }),
  });
  const top = frame(main);
  const all = [top, ...children.map(frame)];
  return { mainFrame: () => top, frames: () => all, url: () => "https://careers.acme.example/jobs/1/login" };
}

const frameOf = (driver: GenericDriver | null) => (driver?.where().frame as unknown as { name: string } | undefined)?.name;

const portal: Fake = { name: "portal", detached: false, fields: 12, form: false };
const signIn: Fake = { name: "sign-in", detached: false, fields: 3, form: true };

describe("an application embedded in a frame of a page with more fields of its own", () => {
  it("reads the frame that reads as the application, not the page's alerts box", async () => {
    const driver = await GenericDriver.attach(pageOf(portal, { ...signIn, name: "ads", fields: 0, form: false }, signIn) as never);
    expect(frameOf(driver)).toBe("sign-in");
  });

  it("keeps the page when it reads as the application itself", async () => {
    const driver = await GenericDriver.attach(pageOf({ ...portal, form: true }, signIn) as never);
    expect(frameOf(driver)).toBe("portal");
  });

  it("keeps the page when no frame reads as the application, or the frame is only a job's boxes", async () => {
    const plain = await GenericDriver.attach(pageOf(portal, { ...signIn, form: false }) as never);
    expect(frameOf(plain)).toBe("portal");
    const widgets = await GenericDriver.attach(pageOf(portal, { ...signIn, widgetsOnly: true }) as never);
    expect(frameOf(widgets)).toBe("portal");
  });

  it("keeps a frame that already has the most fields", async () => {
    const driver = await GenericDriver.attach(pageOf({ ...portal, fields: 2 }, { ...signIn, fields: 9, form: false }) as never);
    expect(frameOf(driver)).toBe("sign-in");
  });
});
