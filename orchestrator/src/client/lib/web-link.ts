/** A job's link if it is a web page; a job added from text alone has a stand-in (urn:) instead. */
export const webLink = (url: string | null | undefined): string | null =>
  url && /^https?:\/\//i.test(url) ? url : null;
