(function () {
  const form = document.querySelector("[data-composer]");
  if (!form) return;

  const note = form.querySelector("#note");
  const title = form.querySelector("#title");
  const tags = form.querySelector("#tags");
  const publish = form.querySelector("[data-publish]");
  // Only there with AI: it fills the empty title and tags, so it has nothing to do once both are
  // filled in. Title and tags are optional, so Publish always publishes.
  const suggest = form.querySelector("[data-suggest]");
  const count = form.querySelector("[data-count]");
  const counters = form.querySelectorAll("[data-counter]");
  const chips = form.querySelector("[data-chips]");
  const buttons = [publish, suggest].filter(Boolean);
  const labels = { publish: "Publish", suggest: "Suggest title & tags" };
  let busy = false;

  function updateSuggest() {
    if (suggest) suggest.disabled = title.value.trim() !== "" && tags.value.trim() !== "";
  }

  // Counted the way the server will count the submitted note (util/postLimits.js): forms send
  // line breaks as CRLF, Mastodon counts UTF-16 code units and Bluesky graphemes of the trimmed
  // note. The limits come from the page, not from this script.
  const segmenter =
    typeof Intl !== "undefined" && Intl.Segmenter
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null;
  const counting = {
    characters: function (text) {
      return text.replace(/\r?\n/g, "\r\n").length;
    },
    graphemes: function (text) {
      const trimmed = text.trim();
      return segmenter ? Array.from(segmenter.segment(trimmed)).length : Array.from(trimmed).length;
    },
  };

  function updateCounter(counter) {
    const limit = Number(counter.dataset.limit);
    const countOf = counting[counter.dataset.unit] || counting.characters;
    const n = countOf(note.value);
    const over = n > limit;
    counter.classList.toggle("is-over", over);
    counter.textContent =
      counter.dataset.counter + " " + n + " / " + limit + (over ? " · will be shortened" : "");
  }

  function updateCount() {
    const n = note.value.length;
    count.textContent = n === 1 ? "1 character" : n + " characters";
    counters.forEach(updateCounter);
  }

  function autosize() {
    note.style.height = "auto";
    note.style.height = note.scrollHeight + 2 + "px";
  }

  function updateChips() {
    chips.replaceChildren(
      ...tags.value
        .split(/\s+/)
        .filter(Boolean)
        .map(function (tag) {
          const chip = document.createElement("span");
          chip.className = "chip";
          chip.textContent = tag;
          return chip;
        }),
    );
  }

  // A chosen photo without alt text gets a gentle warning; it still publishes
  const photos = form.querySelectorAll("[data-photo]");
  photos.forEach(function (photo) {
    const file = photo.querySelector("[data-photo-file]");
    const alt = photo.querySelector("[data-photo-alt]");
    const warning = photo.querySelector("[data-alt-warning]");
    function updateWarning() {
      const chosen = Boolean(file.files && file.files.length);
      warning.hidden = !chosen || alt.value.trim() !== "";
    }
    file.addEventListener("change", updateWarning);
    alt.addEventListener("input", updateWarning);
  });

  note.addEventListener("input", function () {
    updateCount();
    autosize();
  });
  title.addEventListener("input", updateSuggest);
  tags.addEventListener("input", function () {
    updateSuggest();
    updateChips();
  });

  // The shortcut publishes, as Publish is always available
  form.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) form.requestSubmit(publish);
  });

  // The pressed button isn't disabled while the form submits: a disabled button's action would
  // not be sent. A second submit is stopped instead.
  form.addEventListener("submit", function (e) {
    if (busy) return e.preventDefault();
    busy = true;
    const button = e.submitter === suggest && suggest ? suggest : publish;
    button.classList.add("is-busy");
    button.querySelector("[data-label]").textContent =
      button === suggest ? "Thinking…" : "Publishing…";
  });

  // Reset the buttons when the page comes back from the bfcache
  window.addEventListener("pageshow", function () {
    busy = false;
    buttons.forEach(function (button) {
      button.classList.remove("is-busy");
      button.querySelector("[data-label]").textContent =
        labels[button === suggest ? "suggest" : "publish"];
    });
    updateSuggest();
  });

  updateCount();
  updateChips();
  updateSuggest();
  autosize();
})();
