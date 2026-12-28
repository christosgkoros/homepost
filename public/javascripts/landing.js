// The landing page's demo video. Without this script it shows its poster with native controls,
// and nothing moves: the markup has no autoplay attribute. With it, the native controls give way
// to a small pause/play button (WCAG 2.2.2), and the video plays, muted and looping, while it is
// on screen, unless the visitor asked for reduced motion: then it stays on its poster until the
// button starts it. As it plays, the "How it works" step on screen is highlighted.
(function () {
  const video = document.querySelector("[data-demo]");
  const toggle = document.querySelector("[data-demo-toggle]");
  if (!(video instanceof HTMLVideoElement) || !(toggle instanceof HTMLButtonElement)) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const steps = Array.from(document.querySelectorAll(".landing-steps [data-from]"));
  let inView = false;
  // Whether it should play when on screen: the visitor's choice once they used the button
  let wanted = !reduce.matches;
  let chosen = false;

  video.controls = false;
  toggle.hidden = false;

  function label() {
    toggle.setAttribute("aria-label", wanted ? "Pause demo" : "Play demo");
    toggle.classList.toggle("is-playing", wanted);
  }

  function update() {
    label();
    if (inView && wanted) {
      video.muted = true; // muted is what lets a browser play it without a tap
      video.play().catch(function () {
        // A browser that still refuses (such as in battery saving) leaves the poster, and the
        // button to start it with a tap
        wanted = false;
        label();
      });
    } else if (!video.paused) {
      video.pause();
    }
  }

  function highlight() {
    const t = video.currentTime;
    for (const step of steps) {
      const from = Number(step.dataset.from);
      const to = step.dataset.to ? Number(step.dataset.to) : Infinity;
      step.classList.toggle("is-current", t >= from && t < to);
    }
  }

  toggle.addEventListener("click", function () {
    chosen = true;
    wanted = !wanted;
    update();
  });
  video.addEventListener("timeupdate", highlight);
  reduce.addEventListener("change", function () {
    if (!chosen) wanted = !reduce.matches;
    update();
  });

  if (!("IntersectionObserver" in window)) {
    inView = true;
    update();
    return;
  }
  label();
  new IntersectionObserver(
    function (entries) {
      inView = entries[entries.length - 1].isIntersecting;
      update();
    },
    { threshold: 0.25 },
  ).observe(video);
})();
