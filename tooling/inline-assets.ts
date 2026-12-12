import { resolve } from "node:path";

export function inlineAssets(
  html: string,
  stylesheetTag: string,
  scriptTag: string,
  css: string,
  javascript: string,
): string {
  const safeJavascript = javascript.replace(/<\/script/gi, (closing) => `<\\/${closing.slice(2)}`);
  // Callback replacements keep $&, $` and $' inside assets literal.
  return html
    .replace(stylesheetTag, () => `<style>${css}</style>`)
    .replace(scriptTag, () => `<script type="module">${safeJavascript}</script>`);
}

export async function inlineDashboard(directory: string): Promise<string> {
  const indexPath = resolve(directory, "index.html");
  const html = await Bun.file(indexPath).text();
  const stylesheet = html.match(/<link[^>]+href="\.\/(.+?\.css)"[^>]*>/);
  const script = html.match(/<script[^>]+src="\.\/(.+?\.js)"[^>]*><\/script>/);
  if (!stylesheet?.[1] || !script?.[1]) throw new Error("Web build assets could not be inlined");
  const css = await Bun.file(resolve(directory, stylesheet[1])).text();
  const javascript = await Bun.file(resolve(directory, script[1])).text();
  return inlineAssets(html, stylesheet[0], script[0], css, javascript);
}
