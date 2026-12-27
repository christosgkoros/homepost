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

  // A reference to photo slot <n> in the body: ![any text](photo:<n>). The same pattern as
  // PHOTO_REF_PATTERN in util/images.js, so keep the two the same.
  const PHOTO_REF = /!\[[^\]\n]*\]\(photo:(\d+)\)/g;
  const isBlank = function (line) {
    return /^[ \t]*$/.test(line);
  };

  // A copy of replacePhotoRefs in util/images.js: removes each reference that keep(n) refuses, and
  // the line it was alone on with the extra blank lines around it. Lines without a removed
  // reference are kept exactly as they were.
  function removePhotoRefs(text, keep) {
    if (!text.match(PHOTO_REF)) return text;
    const around = new RegExp("([ \\t]*)" + PHOTO_REF.source + "([ \\t]*)", "g");
    const lines = text.split("\n").map(function (line) {
      let removed = false;
      const replaced = line.replace(around, function (match, before, n, after) {
        if (keep(Number(n))) return match;
        removed = true;
        return before && after ? " " : "";
      });
      return { text: replaced, removed: removed && isBlank(replaced) };
    });
    const out = [];
    for (let i = 0; i < lines.length;) {
      if (!lines[i].removed && !isBlank(lines[i].text)) {
        out.push(lines[i++].text);
        continue;
      }
      let j = i;
      while (j < lines.length && (lines[j].removed || isBlank(lines[j].text))) j++;
      const run = lines.slice(i, j);
      const some = function (removed) {
        return run.some(function (line) {
          return line.removed === removed;
        });
      };
      if (!some(true)) {
        run.forEach(function (line) {
          out.push(line.text);
        });
      } else if (i > 0 && j < lines.length && some(false)) out.push("");
      i = j;
    }
    return out.join("\n");
  }

  // The body as it is shared (stripPhotoRefs in util/images.js)
  function sharedText(text) {
    return removePhotoRefs(text, function () {
      return false;
    });
  }

  function updateCounter(counter) {
    const limit = Number(counter.dataset.limit);
    const countOf = counting[counter.dataset.unit] || counting.characters;
    const n = countOf(sharedText(note.value));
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

  // Changes the body from script, keeping the cursor where it was relative to the text around the
  // change (or putting it at `cursor` when given), then counts and sizes it as typing would
  function setNote(value, cursor) {
    const old = note.value;
    if (value === old) return;
    let start = note.selectionStart;
    let end = note.selectionEnd;
    note.value = value;
    if (typeof note.setSelectionRange === "function" && typeof start === "number") {
      if (typeof cursor === "number") {
        start = end = cursor;
      } else {
        // The changed part is between the common start and the common end
        let prefix = 0;
        while (prefix < old.length && old[prefix] === value[prefix]) prefix++;
        let suffix = 0;
        while (
          suffix < old.length - prefix &&
          suffix < value.length - prefix &&
          old[old.length - 1 - suffix] === value[value.length - 1 - suffix]
        ) {
          suffix++;
        }
        const move = function (pos) {
          if (pos <= prefix) return pos;
          if (pos >= old.length - suffix) return pos + value.length - old.length;
          return value.length - suffix;
        };
        start = move(start);
        end = move(end);
      }
      note.setSelectionRange(start, end);
    }
    updateCount();
    autosize();
  }

  // Where Add photo puts a reference: at the cursor once the body has been focused, else at the end
  // (autofocus may have focused it before this script ran)
  let noteFocused = document.activeElement === note;
  note.addEventListener("focus", function () {
    noteFocused = true;
  });

  function refPattern(n) {
    return new RegExp("!\\[[^\\]\\n]*\\]\\(photo:" + n + "\\)", "g");
  }

  // The alt text as it can sit in a reference: one line, no brackets. The server ignores it and
  // uses the alt field, so it only has to read well.
  function refText(alt, n) {
    return "![" + alt.replace(/\s+/g, " ").replace(/[[\]]/g, "") + "](photo:" + n + ")";
  }

  function hasRef(n) {
    return refPattern(n).test(note.value);
  }

  // On its own line with a blank line before and after; the cursor ends up after it
  function insertRef(n, alt) {
    const value = note.value;
    const at = noteFocused && typeof note.selectionStart === "number";
    const start = at ? note.selectionStart : value.length;
    const end = at ? note.selectionEnd : value.length;
    const before = value.slice(0, start).replace(/\s+$/, "");
    const after = value.slice(end).replace(/^[ \t]*\n*/, "");
    const head = (before ? before + "\n\n" : "") + refText(alt, n) + "\n\n";
    setNote(head + after, head.length);
  }

  function syncRef(n, alt) {
    setNote(note.value.replace(refPattern(n), refText(alt, n)));
  }

  function removeRef(n) {
    setNote(
      removePhotoRefs(note.value, function (ref) {
        return ref !== n;
      }),
    );
  }

  // The photo_<n> slots. Each is a file input and its alt text, as the server reads them.
  const slots = Array.prototype.map.call(form.querySelectorAll("[data-photo]"), function (el, i) {
    return {
      n: i + 1,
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
      syncRef(slot.n, slot.alt.value);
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
      if (tooLarge) {
        error = tooLarge;
        return;
      }
      fillSlot(slot, file);
      // A reference kept from before (the photos were lost on a re-render) is reused
      if (hasRef(slot.n)) syncRef(slot.n, slot.alt.value);
      else insertRef(slot.n, slot.alt.value);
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
        removeRef(slot.n);
        clearSlot(slot);
        photoError.textContent = "";
        updateAddPhoto();
        addPhoto.focus();
      });
    });
    updateAddPhoto();
    takeSharedPhotos();
  }

  // Photos shared to Homepost wait in Cache Storage (public/javascripts/sw.js, which uses the same
  // names). Each one under an hour old goes into a slot as if picked with Add photo, and all of
  // them are deleted from the device: nothing is kept twice.
  function takeSharedPhotos() {
    if (typeof caches === "undefined") return;
    const MAX_AGE_MS = 60 * 60 * 1000;
    const TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    caches
      .has("homepost-shared-photos")
      .then(function (has) {
        if (!has) return;
        return caches.open("homepost-shared-photos").then(function (cache) {
          return cache.keys().then(function (keys) {
            keys.sort(function (a, b) {
              return a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
            });
            return Promise.all(
              keys.map(function (key) {
                return cache.match(key).then(function (res) {
                  return cache.delete(key).then(function () {
                    if (!res) return null;
                    const at = Number(res.headers.get("X-Shared-At"));
                    const type = res.headers.get("Content-Type");
                    if (!(Date.now() - at < MAX_AGE_MS) || TYPES.indexOf(type) === -1) return null;
                    const name = decodeURIComponent(res.headers.get("X-File-Name") || "photo");
                    return res.blob().then(function (blob) {
                      return new File([blob], name, { type: type });
                    });
                  });
                });
              }),
            );
          });
        });
      })
      .then(function (files) {
        files = (files || []).filter(Boolean);
        if (files.length) addFiles(files);
      })
      .catch(function () {});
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

  function resetButtons() {
    busy = false;
    buttons.forEach(function (button) {
      button.classList.remove("is-busy");
      button.querySelector("[data-label]").textContent =
        labels[button === suggest ? "suggest" : "publish"];
    });
    updateSuggest();
  }

  // Suggest asks POST /suggest and fills the page in place, so the chosen photos stay. Without
  // fetch (or the page's CSRF token and alert spot) it submits the form as before.
  const csrf = form.querySelector('input[name="_csrf"]');
  const alertBox = form.querySelector("[data-error]");
  const hint = form.querySelector("[data-hint]");
  const badges = {
    title: form.querySelector('[data-ai-badge="title"]'),
    tags: form.querySelector('[data-ai-badge="tags"]'),
  };
  const suggestsInPlace = Boolean(suggest && csrf && alertBox && typeof fetch === "function");

  function showError(message) {
    alertBox.textContent = message;
    alertBox.hidden = !message;
  }

  // The server's { title, tags } or { error }; anything else (a sign-in page, an expired form)
  // becomes a message
  function readSuggestion(res) {
    const type = (res.headers && res.headers.get("content-type")) || "";
    if (type.indexOf("application/json") === -1) {
      return { error: "Couldn't get suggestions. Reload the page and try again." };
    }
    return res.json().then(function (body) {
      if (res.ok && body && typeof body.title === "string" && typeof body.tags === "string") {
        return body;
      }
      return { error: (body && body.error) || "Couldn't get suggestions. Try again in a moment." };
    });
  }

  // Only a field that is still empty is filled: the writer may have typed while waiting
  function fillSuggestion(result) {
    [
      ["title", title],
      ["tags", tags],
    ].forEach(function (pair) {
      const field = pair[1];
      if (field.value.trim() !== "" || !result[pair[0]]) return;
      field.value = result[pair[0]];
      if (badges[pair[0]]) badges[pair[0]].hidden = false;
    });
    updateChips();
    if (hint) hint.textContent = "Review the suggestions, edit anything you like, then publish.";
  }

  function suggestInPlace() {
    showError("");
    return fetch("/suggest", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-CSRF-Token": csrf.value,
      },
      body: JSON.stringify({ note: note.value, title: title.value, tags: tags.value }),
    })
      .then(readSuggestion, function () {
        return { error: "Couldn't reach Homepost. Check your connection and try again." };
      })
      .then(function (result) {
        if (result.error) showError(result.error);
        else fillSuggestion(result);
      })
      .then(resetButtons, resetButtons);
  }

  // The pressed button isn't disabled while the form submits: a disabled button's action would
  // not be sent. A second submit is stopped instead.
  form.addEventListener("submit", function (e) {
    if (busy) return e.preventDefault();
    busy = true;
    const button = e.submitter === suggest && suggest ? suggest : publish;
    button.classList.add("is-busy");
    button.querySelector("[data-label]").textContent =
      button === suggest ? "Thinking…" : "Publishing…";
    if (button === suggest && suggestsInPlace) {
      e.preventDefault();
      suggestInPlace();
    }
  });

  // Reset the buttons when the page comes back from the bfcache
  window.addEventListener("pageshow", resetButtons);

  // The service worker that receives shared photos. Browsers only allow one on a secure origin
  // (https, or localhost and 127.0.0.1).
  if (window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(function () {});
  }

  updateCount();
  updateChips();
  updateSuggest();
  autosize();
})();
