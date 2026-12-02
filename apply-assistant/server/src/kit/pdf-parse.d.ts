// pdf-parse's library entry (the package root runs a debug self-test when loaded as ESM).
declare module "pdf-parse/lib/pdf-parse.js" {
  const pdfParse: (data: Buffer) => Promise<{ text: string; numpages: number }>;
  export default pdfParse;
}
