/**
 * Where a captcha's challenge frame was when Submit was refused for it ("CAPTCHA on the page").
 * Sends on a form with an invisible captcha were held so a few seconds after Submit, and the trace
 * couldn't tell a picture challenge shown to a person from a frame only counted as shown: placed off
 * the window, covered by something else, or in a tab no one looked at. Told before the hold, which
 * is unchanged. Runs inside the form's frame; self-contained. Never the captcha's answer, only
 * whether its box holds one.
 */
export interface ChallengeFrame {
  readonly kind: string; // "recaptcha" or "hcaptcha"
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly inView: boolean; // some of it inside the window
  readonly onTop: boolean; // its middle is the frame itself, nothing drawn over it
  readonly visibility: string; // as computed on the frame
  readonly opacity: number; // the lowest on the frame and the elements around it
}

export interface ChallengeSeen {
  readonly page: string; // the tab as the page sees it: "visible" or "hidden"
  readonly focused: boolean;
  readonly window: { readonly width: number; readonly height: number };
  readonly frames: readonly ChallengeFrame[];
  readonly answers: number; // captcha answer boxes on the page
  readonly answered: number; // of them, holding an answer
}

export function readChallengeFrames(): ChallengeSeen {
  const frames = [
    ...document.querySelectorAll<HTMLIFrameElement>(
      'iframe[src*="bframe"], iframe[src*="hcaptcha"][src*="challenge"]',
    ),
  ]
    .slice(0, 4)
    .map((f) => {
      const r = f.getBoundingClientRect();
      let opacity = 1;
      for (let at: Element | null = f; at; at = at.parentElement) {
        const o = parseFloat(getComputedStyle(at).opacity);
        if (!Number.isNaN(o)) opacity = Math.min(opacity, o);
      }
      const inView = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      return {
        kind: /hcaptcha/i.test(f.src) ? "hcaptcha" : "recaptcha",
        width: Math.round(r.width),
        height: Math.round(r.height),
        top: Math.round(r.top),
        left: Math.round(r.left),
        inView,
        onTop: inView && document.elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2) === f,
        visibility: getComputedStyle(f).visibility,
        opacity: Math.round(opacity * 100) / 100,
      };
    });
  const answers = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "[name='g-recaptcha-response'], [name='h-captcha-response'], [name='cf-turnstile-response']",
    ),
  ];
  return {
    page: document.visibilityState,
    focused: typeof document.hasFocus === "function" && document.hasFocus(),
    window: { width: innerWidth, height: innerHeight },
    frames,
    answers: answers.length,
    answered: answers.filter((a) => a.value).length,
  };
}

/** One line for the trace: the challenge frame as it was when the site's refusal was read. */
export function describeChallengeFrames(seen: ChallengeSeen, waitedMs: number): string {
  const frames =
    seen.frames
      .map(
        (f) =>
          `${f.kind} challenge ${f.width}x${f.height} at ${f.left},${f.top} (${f.inView ? "in the window" : "outside the window"}, ${f.onTop ? "on top" : "not on top"}, visibility ${f.visibility}, opacity ${f.opacity})`,
      )
      .join("; ") || "no challenge frame";
  return `Submit refused for a captcha ${Math.round(waitedMs / 1000)}s after the click: ${frames}; tab ${seen.page}, ${seen.focused ? "focused" : "not focused"}, window ${seen.window.width}x${seen.window.height}; captcha answers filled: ${seen.answered} of ${seen.answers}`;
}
