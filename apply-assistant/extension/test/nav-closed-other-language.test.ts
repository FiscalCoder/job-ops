// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED, CLOSED_ELSEWHERE, MISSING, readNavPage } from "../src/autopilot/nav-page";

/**
 * A careers site opened in another locale (a Workday link with "/es/" in it) says its removed
 * posting is gone in that language. The plain-code reader calls that closed in the page's own
 * words, so it expires like any closed posting, instead of leaving it to Claude, whose verdict
 * is only held.
 */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("a removed posting in the page's own language", () => {
  it("a Workday page in Spanish saying the page doesn't exist is closed", () => {
    document.title = "Workday";
    document.body.innerHTML = `<header><a href="https://acme.example/es/Careers">Inicio</a><button>Iniciar sesión</button></header>
      <main><div role="alert"><h2>La página que busca no existe</h2></div>
      <a href="https://acme.example/es/Careers">Buscar empleos</a></main>`;
    const page = readNavPage();
    expect(page.closed).toMatch(/página que busca no existe/i);
    expect(page.form).toBe(false);
    expect(page.apply).toEqual([]);
  });

  it("English wording still comes first", () => {
    document.title = "Careers";
    document.body.innerHTML = `<h1>Sorry, this job is no longer available</h1><p>La página que busca no existe</p>`;
    expect(readNavPage().closed).toBe("job is no longer available");
  });

  it("only near the top, like the other closed wording", () => {
    document.title = "Desarrollador | Acme";
    document.body.innerHTML = `<h1>Desarrollador</h1><button>Postularse</button><p>${"Construimos cosas. ".repeat(100)}</p><p>Si la página no existe, escríbenos.</p>`;
    expect(readNavPage().closed).toBeNull();
  });

  it("wording", () => {
    for (const text of [
      "La página que busca no existe",
      "La pagina que buscas no existe",
      "A página que você está procurando não existe",
      "La page que vous recherchez n'existe pas",
      "Die gesuchte Seite existiert nicht",
      "La pagina che stai cercando non esiste",
      "Esta oferta ya no está disponible",
      "Cette offre n'est plus disponible",
      "Diese Stelle ist nicht mehr verfügbar",
    ])
      expect(CLOSED_ELSEWHERE.test(text), text).toBe(true);
    for (const text of [
      "Página de inicio",
      "Postularse ahora. No existe un plazo fijo.",
      "La oferta está disponible para todos",
      "Page 2 of 5",
      "Ver todas las ofertas disponibles",
    ])
      expect(CLOSED_ELSEWHERE.test(text), text).toBe(false);
    // Not already known: this is the fallback for what the English wording misses.
    expect(CLOSED.test("La página que busca no existe")).toBe(false);
    expect(MISSING.test("La página que busca no existe")).toBe(false);
  });
});
