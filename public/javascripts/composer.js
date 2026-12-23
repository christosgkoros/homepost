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

  // The photo_<n> slots. Each is a file input and its alt text, as the server reads them.
  const slots = Array.prototype.map.call(form.querySelectorAll("[data-photo]"), function (el) {
    return {
      el: el,
      file: el.querySelector("[data-photo-file]"),
      alt: el.querySelector("[data-photo-alt]"),
      warning: el.querySelector("[data-alt-warning]"),
      thumb: el.querySelector("[data-photo-thumb]"),
      name: el.querySelector("[data-photo-name]"),
      remove: el.querySelector("[data-photo-remove]"),
      url: null,
    };
  });

  function slotFile(slot) {
    return slot.file.files && slot.file.files.length ? slot.file.files[0] : null;
  }

  // A chosen photo without alt text gets a gentle warning; it still publishes
  function updateWarning(slot) {
    slot.warning.hidden = !slotFile(slot) || slot.alt.value.trim() !== "";
  }

  slots.forEach(function (slot) {
    slot.file.addEventListener("change", function () {
      updateWarning(slot);
    });
    slot.alt.addEventListener("input", function () {
      updateWarning(slot);
    });
  });

  // With DataTransfer (to fill a file input from script), the slots hide behind one Add photo
  // button and each filled slot shows as a row. Without it the plain inputs stay.
  const photos = form.querySelector("[data-photos]");
  const picker = photos && photos.querySelector("[data-photo-picker]");
  const addPhoto = photos && photos.querySelector("[data-photo-add]");
  const photoError = photos && photos.querySelector("[data-photo-error]");
  const MB = 1024 * 1024;

  function canFillInputs() {
    try {
      return typeof DataTransfer === "function" && Boolean(new DataTransfer().files);
    } catch {
      return false;
    }
  }

  function freeSlot() {
    return (
      slots.find(function (slot) {
        return !slotFile(slot);
      }) || null
    );
  }

  function updateAddPhoto() {
    const full = !freeSlot();
    addPhoto.disabled = full;
    addPhoto.querySelector("[data-label]").textContent = full
      ? slots.length + " photos is the limit"
      : "Add photo";
  }

  // The same message the server gives (util/multipart.js), or null when the file fits
  function sizeError(file) {
    const each = Number(photos.dataset.maxPhotoMb);
    const together = Number(photos.dataset.maxTotalMb);
    const used = slots.reduce(function (sum, slot) {
      const chosen = slotFile(slot);
      return sum + (chosen ? chosen.size : 0);
    }, 0);
    if (file.size <= each * MB && used + file.size <= together * MB) return null;
    return "Photos must be " + each + " MB or smaller each, and " + together + " MB together.";
  }

  function fillSlot(slot, file) {
    const files = new DataTransfer();
    files.items.add(file);
    slot.file.files = files.files;
    slot.url = URL.createObjectURL(file);
    slot.thumb.src = slot.url;
    slot.name.textContent = file.name;
    slot.el.classList.add("is-filled");
    updateWarning(slot);
  }

  function clearSlot(slot) {
    slot.file.value = "";
    if (slot.url) URL.revokeObjectURL(slot.url);
    slot.url = null;
    slot.thumb.removeAttribute("src");
    slot.name.textContent = "";
    slot.alt.value = "";
    slot.el.classList.remove("is-filled");
    updateWarning(slot);
  }

  // Each file goes into the next free slot until the slots run out
  function addFiles(files) {
    let error = "";
    Array.prototype.forEach.call(files, function (file) {
      const slot = freeSlot();
      if (!slot) return;
      const tooLarge = sizeError(file);
      if (tooLarge) error = tooLarge;
      else fillSlot(slot, file);
    });
    photoError.textContent = error;
    updateAddPhoto();
  }

  if (picker && addPhoto && photoError && slots.length && canFillInputs()) {
    photos.classList.add("is-enhanced");
    addPhoto.addEventListener("click", function () {
      picker.click();
    });
    picker.addEventListener("change", function () {
      addFiles(picker.files);
      picker.value = "";
    });
    slots.forEach(function (slot) {
      // A photo kept in its input (back from the bfcache) shows as a row
      if (slotFile(slot)) fillSlot(slot, slotFile(slot));
      slot.remove.addEventListener("click", function () {
        clearSlot(slot);
        photoError.textContent = "";
        updateAddPhoto();
        addPhoto.focus();
      });
    });
    updateAddPhoto();
  }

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
