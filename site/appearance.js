// Set the palette before first paint, even when the page is opened as a local file.
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
const key = "zepplens-theme";
let preference;
function restoreTheme() {
  try {
    preference = localStorage.getItem(key);
  } catch {
    // Keep the in-memory preference when storage is disabled.
  }
  applyTheme();
}

function applyTheme() {
  const dark = preference ? preference === "dark" : systemTheme.matches;
  root.dataset.theme = dark ? "dark" : "light";
  document.querySelector("#theme")?.setAttribute("aria-pressed", String(dark));
  for (const image of document.querySelectorAll("picture [data-light]")) {
    image.srcset = image.dataset[root.dataset.theme];
  }
}
restoreTheme();
window.addEventListener("pageshow", restoreTheme);
document.addEventListener("DOMContentLoaded", () => {
  applyTheme();
  systemTheme.addEventListener("change", applyTheme);
  document.querySelector("#theme").addEventListener("click", () => {
    preference = root.dataset.theme === "dark" ? "light" : "dark";
    applyTheme();
    try {
      localStorage.setItem(key, preference);
    } catch {
      // Keep the in-memory preference.
    }
  });
});
