(function () {
  const form = document.querySelector("[data-composer]");
  if (!form) return;

  const note = form.querySelector("#note");
  const title = form.querySelector("#title");
  const tags = form.querySelector("#tags");
  const submit = form.querySelector("[data-submit]");
  const label = form.querySelector("[data-label]");
  const count = form.querySelector("[data-count]");
  const counters = form.querySelectorAll("[data-counter]");
  const chips = form.querySelector("[data-chips]");

  // The server suggests a title/tags when either is empty (if AI is available), and publishes
  // otherwise; without AI both are required, so the button always publishes
  const ai = form.dataset.ai === "on";
  function willPublish() {
    return !ai || (title.value.trim() !== "" && tags.value.trim() !== "");
  }

  function updateLabel() {
    label.textContent = willPublish() ? "Publish" : "Suggest title & tags";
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

  note.addEventListener("input", function () {
    updateCount();
    autosize();
  });
  title.addEventListener("input", updateLabel);
  tags.addEventListener("input", function () {
    updateLabel();
    updateChips();
  });

  form.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) form.requestSubmit();
  });

  form.addEventListener("submit", function (e) {
    if (submit.disabled) return e.preventDefault();
    const publishing = willPublish();
    submit.disabled = true;
    submit.classList.add("is-busy");
    label.textContent = publishing ? "Publishing…" : "Thinking…";
  });

  // Re-enable the button when the page comes back from the bfcache
  window.addEventListener("pageshow", function () {
    submit.disabled = false;
    submit.classList.remove("is-busy");
    updateLabel();
  });

  updateCount();
  updateChips();
  autosize();
})();
