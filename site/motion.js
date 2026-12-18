const menu = document.querySelector("#menu");
const nav = document.querySelector("#nav");
function showMenu(open) {
  nav.classList.toggle("open", open);
  menu.setAttribute("aria-expanded", String(open));
  if (open) nav.querySelector("a").focus();
}
document.addEventListener("click", (event) =>
  showMenu(menu.contains(event.target) && !nav.classList.contains("open")),
);
nav.addEventListener("focusout", (event) => {
  if (!nav.contains(event.relatedTarget) && event.relatedTarget !== menu) showMenu(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    showMenu(false);
    menu.focus();
  }
});

const caption = document.querySelector("#caption");
const preview = document.querySelector(".screen img");
const views = {
  insights: [caption.textContent, preview.alt],
  workouts: [
    "Browse individual sessions, filter by sport and open a workout to see its details.",
    "Open the sample workout history",
  ],
  overview: [
    "See sleep, movement and heart rate together. Spot missing days before comparing weeks.",
    "Open the sample weekly overview",
  ],
};
const choices = document.querySelectorAll("[data-view]");
for (const button of choices) {
  button.addEventListener("click", () => {
    const view = button.dataset.view;
    for (const choice of choices) choice.setAttribute("aria-pressed", String(choice === button));
    [caption.textContent, preview.alt] = views[view];
    for (const link of document.querySelectorAll("#explore,.screen"))
      link.href = `demo.html#/${view}`;
    for (const image of document.querySelectorAll("picture [data-light]")) {
      const base = `views/${view}${image.matches("source") ? "-mobile" : ""}`;
      image.dataset.light = `${base}-light.webp`;
      image.dataset.dark = `${base}.webp`;
    }
    applyTheme();
  });
}

const platform = document.querySelector("#platform");
const commands = document.querySelector("#commands");
const note = document.querySelector("#platform-note");
const macNote = note.textContent;
const copy = document.querySelector("#copy");
const brew = commands.textContent;
const download =
  "https://github.com/benceHornyak/zepplens/releases/latest/download/zepplens-windows-x64.exe";
const installs = {
  "darwin-arm64": brew,
  "linux-x64": brew,
  "windows-x64.exe": `Invoke-WebRequest ${download} -OutFile zepplens.exe\n.\\zepplens.exe setup --open`,
};
function syncPlatform() {
  commands.textContent = installs[platform.value] ?? brew;
  note.textContent =
    platform.value === "darwin-arm64"
      ? macNote
      : platform.value === "linux-x64"
        ? "Experimental. Homebrew on Linux, or download zepplens-linux-x64 from Releases. Live Zepp sign-in is unverified."
        : "Experimental. Run in PowerShell. Move zepplens.exe to a folder on your PATH to use it anywhere. Live Zepp sign-in is unverified.";
  copy.textContent = "Copy";
}
platform.addEventListener("change", syncPlatform);
// Form values can be restored after pageshow without firing change.
window.addEventListener("pageshow", () => requestAnimationFrame(syncPlatform));
let reset;
copy.addEventListener("click", async () => {
  syncPlatform();
  try {
    await navigator.clipboard.writeText(commands.textContent);
    copy.textContent = "Copied";
  } catch {
    window.getSelection().selectAllChildren(commands);
    copy.textContent = "Selected";
  }
  clearTimeout(reset);
  reset = setTimeout(() => {
    copy.textContent = "Copy";
  }, 2000);
});

const reveal = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.replace("waiting", "arrived");
    reveal.unobserve(entry.target);
  }
});
for (const element of document.querySelectorAll("[data-reveal]")) {
  element.classList.add("waiting");
  reveal.observe(element);
}
