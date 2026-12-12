// Stagger siblings that enter together. Unobserved content stays visible by default.
if ("IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const reveal = new IntersectionObserver(
    (entries) => {
      let delay = 0;
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.style.setProperty("--delay", `${delay}ms`);
        target.classList.add("arrived");
        reveal.unobserve(target);
        delay = Math.min(delay + 80, 320);
      }
    },
    { rootMargin: "0px 0px -5% 0px" },
  );
  for (const item of document.querySelectorAll(
    "article, .split > div:first-child, #setup h3, #setup pre, details, #dashboard .label",
  )) {
    reveal.observe(item);
  }
}
