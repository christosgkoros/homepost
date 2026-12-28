// The landing page's demo video: it plays, muted and looping, while it is on screen, unless the
// visitor asked for reduced motion. Then it stays on its poster, with the controls to play it.
// The markup has no autoplay attribute, so without this script nothing moves either.
(function () {
  const video = document.querySelector("[data-demo]");
  if (!(video instanceof HTMLVideoElement)) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  let inView = false;

  function update() {
    if (inView && !reduce.matches) {
      video.muted = true; // muted is what lets a browser play it without a tap
      // A browser that still refuses (such as in battery saving) leaves the poster and controls
      video.play().catch(function () {});
    } else if (!video.paused) {
      video.pause();
    }
  }

  reduce.addEventListener("change", update);
  if (!("IntersectionObserver" in window)) {
    inView = true;
    update();
    return;
  }
  new IntersectionObserver(
    function (entries) {
      inView = entries[entries.length - 1].isIntersecting;
      update();
    },
    { threshold: 0.25 },
  ).observe(video);
})();
