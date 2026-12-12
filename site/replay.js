const timeline = document.querySelector("#timeline");
const wave = document.querySelector("#wave");
const play = document.querySelector("#play");
const duration = Number(timeline.max);
const bpm = document.querySelector("#bpm");
const pace = document.querySelector("#pace");
const elapsed = document.querySelector("#elapsed");

function clock(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// A synthetic run with a warmup, several faster efforts and a finishing kick.
function effort(t) {
  const rhythm = Math.sin(t * 37) + 0.6 * Math.sin(t * 73) + 0.4 * Math.cos(t * 121);
  return Math.min(1, 0.44 * Math.min(1, t * 9) + 0.15 * rhythm + 0.35 * t ** 5);
}

function render() {
  const seconds = Number(timeline.value);
  const t = seconds / duration;
  const intensity = effort(t);
  bpm.textContent = Math.round(100 + 35 * Math.min(1, t * 7) + intensity * 37);
  pace.textContent = clock(Math.round(339 - intensity * 60));
  elapsed.textContent = clock(seconds);
  timeline.setAttribute("aria-valuetext", `${clock(seconds)} of ${clock(duration)}`);
  timeline.parentElement.style.setProperty("--progress", `${100 * t}%`);
  const count = wave.childElementCount;
  for (let i = 0; i < count; i++) wave.children[i].classList.toggle("played", i + 0.5 <= count * t);
}

new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  wave.setAttribute("viewBox", `0 0 ${width} 64`);
  wave.replaceChildren();
  for (let x = 2; x < width; x += 5.5) {
    const height = 4 + Math.max(0, effort(x / width)) * (18 + 10 * Math.sin(x * 11) ** 2);
    const bar = document.createElementNS("http://www.w3.org/2000/svg", "path");
    bar.setAttribute("d", `M${x} ${32 - height}v${height * 2}`);
    wave.append(bar);
  }
  render();
}).observe(wave);
let frame;
function pause() {
  cancelAnimationFrame(frame);
  play.classList.remove("playing");
  play.setAttribute("aria-label", "Play sample run");
}
play.addEventListener("click", () => {
  if (play.classList.contains("playing")) return pause();
  play.classList.add("playing");
  play.setAttribute("aria-label", "Pause sample run");
  const start = Number(timeline.value) % duration;
  const started = performance.now();
  function tick(now) {
    timeline.value = String(start + (now - started) * 0.12);
    render();
    if (Number(timeline.value) >= duration) pause();
    else frame = requestAnimationFrame(tick);
  }
  frame = requestAnimationFrame(tick);
});
timeline.addEventListener("input", () => {
  pause();
  render();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pause();
});
timeline.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  pause();
  timeline.valueAsNumber += event.key === "ArrowRight" ? 30 : -30;
  render();
});
