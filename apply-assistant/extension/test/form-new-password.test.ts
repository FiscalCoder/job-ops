// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { fillNewPasswords } from "../src/unattended/form-password";

/**
 * Avature (Tesco) asks for a new account's password on the application form itself. Only sign-in
 * and sign-up pages got one, so the form was held: "Required and still empty: Password".
 */

beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = function () {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  };
});

async function fill(html: string) {
  document.body.innerHTML = html;
  let box: HTMLInputElement | null = null;
  const handle = (el: Element) => ({
    click: async () => void (box = el as HTMLInputElement),
    evaluate: async (fn: (e: Element) => unknown) => fn(el),
  });
  const frame = {
    evaluate: async (fn: () => unknown) => fn(),
    $$: async (css: string) => [...document.querySelectorAll(css)].map(handle),
    url: () => "https://careers.example.com/Register",
  };
  const page = { keyboard: { type: async (text: string) => void (box && (box.value += text)) } };
  const password = vi.fn(async () => "Made-Up-Passw0rd");
  const count = await fillNewPasswords(page as never, frame as never, password);
  return { count, asked: password.mock.calls, values: [...document.querySelectorAll<HTMLInputElement>("input[type=password]")].map((i) => i.value) };
}

const NEW = `<form><input id="name" value="Ada"><input type="password" autocomplete="new-password"><input type="password" autocomplete="new-password"></form>`;

it("a new account's password and its confirmation get the site's own password", async () => {
  expect(await fill(NEW)).toEqual({ count: 2, asked: [["careers.example.com"]], values: ["Made-Up-Passw0rd", "Made-Up-Passw0rd"] });
  // Two in one form are a new one and its confirmation, whatever the site calls them.
  expect((await fill(NEW.replaceAll(' autocomplete="new-password"', ""))).count).toBe(2);
});

it("a sign-in's password, one typed already and a hidden one are left alone, and no password is asked for", async () => {
  const none = { count: 0, asked: [] };
  expect(await fill(`<form><input type="password" autocomplete="current-password"></form>`)).toMatchObject(none);
  expect(await fill(`<form><input type="password"></form>`)).toMatchObject(none);
  expect(await fill(NEW.replaceAll("new-password\"", "new-password\" value=\"yours\""))).toMatchObject({ ...none, values: ["yours", "yours"] });
  expect(await fill(NEW.replace("<form>", "<form hidden>"))).toMatchObject(none);
});
