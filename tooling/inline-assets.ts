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
