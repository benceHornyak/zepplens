// Illustrative signals only. Each contour is a slice through the same surface.
const signals = [
  {
    name: "Heart rate",
    value: 148,
    unit: "bpm",
    icon: "M12 22 3 13C-5 4 7-2 12 6 17-2 29 4 21 13Z",
    peak: 0.59,
  },
  {
    name: "Sleep",
    value: "7h 42",
    unit: "min",
    icon: "M21 15A10 10 0 0 1 9 2a10 10 0 1 0 12 13",
    peak: 0.42,
  },
  {
    name: "Movement",
    value: "9,614",
    unit: "steps",
    icon: "M14 1 3 14h8l-1 9 11-14h-8Z",
    peak: 0.69,
  },
];
const canvas = document.querySelector("canvas");
const ctx = canvas.getContext("2d");
const pin = document.querySelector(".pin");
let current = 0;
function draw(index) {
  current = (index + signals.length) % signals.length;
  const signal = signals[current];
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  const bell = (x, center, spread) => Math.exp(-(((x - center) / spread) ** 2));
  function surface(x, z) {
    const shift = x + 0.12 * z + 0.033 * Math.sin(7 * z + 5 * x + current);
    const summit = signal.peak + 0.033 * Math.sin(5 * signal.peak + current);
    const ridge =
      0.64 * bell(shift, summit, 0.105) * bell(z, 0.14, 0.53) +
      0.32 * bell(shift, 0.3, 0.095) * bell(z, 0.32, 0.49) +
      0.38 * bell(shift, 0.89, 0.12) * bell(z, 0.48, 0.41) +
      0.16 * bell(shift, 0.62, 0.18) * bell(z, 0.7, 0.25);
    const ripples =
      0.04 * Math.sin(24 * x + 6 * z) +
      0.02 * Math.sin(52 * x - 5 * z) +
      0.012 * Math.cos(88 * x + 4 * z);
    return 0.72 + 0.24 * z - (ridge + ripples + 0.07) * Math.sin(Math.PI * x) ** 0.6;
  }
  ctx.lineWidth = 2.2;
  for (let row = 0; row <= 88; row++) {
    const z = row / 88;
    ctx.beginPath();
    for (let i = 0; i <= 600; i++) {
      const x = i / 600;
      ctx.lineTo(x * width, surface(x, z) * height);
    }
    ctx.strokeStyle = `hsl(${15 + z * 4} 96% ${49 + z * 12}%)`;
    ctx.stroke();
  }
  pin.style.left = `${signal.peak * 100}%`;
  pin.style.top = `${surface(signal.peak, 0) * 100}%`;
  pin.querySelector("path").setAttribute("d", signal.icon);
  pin.querySelector("strong").textContent = signal.value;
  pin.querySelector("small").textContent = signal.unit;
  document.querySelector("#signal").textContent =
    `Fig. 0${current + 1}  /  ${signal.name} · Sample`;
}
document.querySelectorAll("figcaption button").forEach((button, index) => {
  button.addEventListener("click", () => draw(current + (index ? 1 : -1)));
});
draw(0);
