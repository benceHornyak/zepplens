import { expect, test } from "bun:test";
import { inlineAssets } from "../inline-assets";

test("embeds replacement metacharacters literally and escapes closing script tags", () => {
  const html =
    '<html><head><link href="./style.css"></head><body><div id="root"></div><script src="./app.js"></script></body></html>';
  const js = 'const replacements = ["$&", "$`", "$\'", "</SCRIPT>"];';
  const result = inlineAssets(
    html,
    '<link href="./style.css">',
    '<script src="./app.js"></script>',
    'a::after{content:"$&"}',
    js,
  );
  expect(result).toContain('a::after{content:"$&"}');
  expect(result).toContain('const replacements = ["$&", "$`", "$\'", "<\\/SCRIPT>"];');
  expect(result.match(/<\/script>/gi)).toHaveLength(1);
  expect(result.match(/<html>/g)).toHaveLength(1);
});
