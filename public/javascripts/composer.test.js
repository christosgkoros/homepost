// Runs the browser script against a small stand-in for the composer's DOM
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { stripPhotoRefs } from "../../util/images.js";
import { noteCounters } from "../../util/postLimits.js";

const source = readFileSync(path.join(import.meta.dirname, "composer.js"), "utf8");

function element(extra = {}) {
  const listeners = {};
  const classes = new Set();
  return {
    value: "",
    textContent: "",
    style: {},
    dataset: {},
    scrollHeight: 0,
    listeners,
    addEventListener: (type, fn) => (listeners[type] = fn),
    replaceChildren: () => {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    ...extra,
  };
}

// A submit button with its own label, as views/index.pug renders them
function button(text) {
  const label = element({ textContent: text });
  return element({ disabled: false, label, querySelector: () => label });
}

// A file input: setting its value to "" clears its files, as in a browser
function fileInput() {
  const input = element({ files: [], clicks: 0, click: () => input.clicks++ });
  Object.defineProperty(input, "value", {
    get: () => (input.files.length ? "C:\\fakepath\\" + input.files[0].name : ""),
    set: (value) => {
      if (value === "") input.files = [];
    },
  });
  return input;
}

// A photo slot as views/index.pug renders it
function photoSlot() {
  const thumb = element({ src: "" });
  thumb.removeAttribute = (name) => (thumb[name] = "");
  const parts = {
    "[data-photo-file]": fileInput(),
    "[data-photo-alt]": element(),
    "[data-alt-warning]": element({ hidden: true }),
    "[data-photo-thumb]": thumb,
    "[data-photo-name]": element(),
    "[data-photo-remove]": element(),
  };
  return element({ parts, querySelector: (selector) => parts[selector] });
}

// The Photos fieldset: the hidden picker, Add photo and the error line
function photosFieldset() {
  const label = element({ textContent: "Add photo" });
  const parts = {
    "[data-photo-picker]": fileInput(),
    "[data-photo-add]": element({ disabled: false, label, querySelector: () => label, focus() {} }),
    "[data-photo-error]": element(),
  };
  return element({
    parts,
    dataset: { maxPhotoMb: "10", maxTotalMb: "30" },
    querySelector: (selector) => parts[selector],
  });
}

// What the browser gives the script to fill file inputs and show thumbnails
class FakeDataTransfer {
  constructor() {
    this.list = [];
    this.items = { add: (file) => this.list.push(file) };
  }
  get files() {
    return this.list;
  }
}

function fakeURL() {
  let next = 0;
  const live = new Set();
  return {
    live,
    createObjectURL: () => {
      const url = "blob:" + ++next;
      live.add(url);
      return url;
    },
    revokeObjectURL: (url) => live.delete(url),
  };
}

// The Body: a textarea with a cursor
function textarea(value) {
  const el = element({ selectionStart: 0, selectionEnd: 0 });
  el.value = value;
  el.setSelectionRange = (start, end) => {
    el.selectionStart = start;
    el.selectionEnd = end;
  };
  return el;
}

function composer(
  counterData = [],
  { ai = false, photos = [], fieldset = null, globals = {}, note = "" } = {},
) {
  const els = {
    "#note": textarea(note),
    "#title": element(),
    "#tags": element(),
    "[data-publish]": button("Publish"),
    "[data-count]": element(),
    "[data-chips]": element(),
  };
  if (ai) els["[data-suggest]"] = button("Suggest title & tags");
  if (fieldset) els["[data-photos]"] = fieldset;
  const counters = counterData.map((dataset) => element({ dataset }));
  const submitted = [];
  const form = element({
    dataset: { ai: ai ? "on" : "off" },
    querySelector: (selector) => els[selector] || null,
    querySelectorAll: (selector) =>
      ({ "[data-counter]": counters, "[data-photo]": photos })[selector] || [],
    requestSubmit: (submitter) => submitted.push(submitter),
  });
  const document = {
    querySelector: (selector) => (selector === "[data-composer]" ? form : null),
    createElement: () => element(),
  };
  const window = element();
  vm.runInNewContext(source, { document, window, Intl, ...globals });
  const type = (text) => {
    els["#note"].value = text;
    els["#note"].listeners.input();
  };
  const fill = (field, text) => {
    els[field].value = text;
    els[field].listeners.input();
  };
  // Returns whether the submit was stopped
  const submit = (submitter) => {
    let stopped = false;
    form.listeners.submit({ submitter, preventDefault: () => (stopped = true) });
    return stopped;
  };
  return {
    type,
    fill,
    submit,
    submitted,
    form,
    window,
    note: els["#note"],
    publish: els["[data-publish]"],
    suggest: els["[data-suggest]"],
    count: els["[data-count]"],
    counters,
  };
}

describe("composer actions", () => {
  it("without AI has only Publish, which publishes with an empty title and tags", () => {
    const c = composer();
    expect(c.suggest).toBeUndefined();
    expect(c.submit(c.publish)).toBe(false);
    expect(c.publish.label.textContent).toBe("Publishing…");
    expect(c.publish.classList.contains("is-busy")).toBe(true);
    // A disabled button's action isn't sent, so the pressed button stays enabled
    expect(c.publish.disabled).toBe(false);
  });

  it("with AI offers Suggest until both fields are filled in, and never relabels Publish", () => {
    const c = composer([], { ai: true });
    expect(c.suggest.disabled).toBe(false);
    c.fill("#title", "A title");
    expect(c.suggest.disabled).toBe(false);
    c.fill("#tags", "a b");
    expect(c.suggest.disabled).toBe(true);
    c.fill("#title", " ");
    expect(c.suggest.disabled).toBe(false);
    expect(c.publish.label.textContent).toBe("Publish");
    expect(c.suggest.label.textContent).toBe("Suggest title & tags");
  });

  it("shows which action is running and stops a second submit", () => {
    const c = composer([], { ai: true });
    expect(c.submit(c.suggest)).toBe(false);
    expect(c.suggest.label.textContent).toBe("Thinking…");
    expect(c.suggest.classList.contains("is-busy")).toBe(true);
    expect(c.publish.label.textContent).toBe("Publish");
    expect(c.submit(c.publish)).toBe(true);

    // Back from the bfcache, both buttons work again
    c.window.listeners.pageshow();
    expect(c.suggest.label.textContent).toBe("Suggest title & tags");
    expect(c.suggest.classList.contains("is-busy")).toBe(false);
    expect(c.submit(c.publish)).toBe(false);
    expect(c.publish.label.textContent).toBe("Publishing…");
  });

  it("publishes with ⌘↵", () => {
    const c = composer([], { ai: true });
    c.form.listeners.keydown({ key: "Enter", metaKey: true });
    expect(c.submitted).toEqual([c.publish]);
  });
});

describe("composer photos", () => {
  it("warns about a chosen photo without alt text, and never stops the submit", () => {
    const slot = photoSlot();
    const c = composer([], { photos: [slot] });
    const file = slot.parts["[data-photo-file]"];
    const alt = slot.parts["[data-photo-alt]"];
    const warning = slot.parts["[data-alt-warning]"];

    file.files = [{ name: "IMG_0001.jpg" }];
    file.listeners.change();
    expect(warning.hidden).toBe(false);
    expect(c.submit(c.publish)).toBe(false);

    alt.value = "A cat on a wall";
    alt.listeners.input();
    expect(warning.hidden).toBe(true);

    alt.value = " ";
    alt.listeners.input();
    expect(warning.hidden).toBe(false);

    file.files = [];
    file.listeners.change();
    expect(warning.hidden).toBe(true);
  });

  it("keeps the plain inputs when the browser can't fill a file input", () => {
    const fieldset = photosFieldset();
    composer([], { photos: [photoSlot()], fieldset, globals: { URL: fakeURL() } });
    expect(fieldset.classList.contains("is-enhanced")).toBe(false);
  });
});

describe("composer Add photo", () => {
  const MB = 1024 * 1024;
  const photo = (name, size = MB) => ({ name, size });

  function setup({ note = "", alts = [], counters = [] } = {}) {
    const slots = [1, 2, 3, 4].map(photoSlot);
    // Alt texts the page kept, as on a re-render
    alts.forEach((alt, i) => (slots[i].parts["[data-photo-alt]"].value = alt));
    const fieldset = photosFieldset();
    const url = fakeURL();
    const c = composer(counters, {
      photos: slots,
      fieldset,
      note,
      globals: { DataTransfer: FakeDataTransfer, URL: url },
    });
    const picker = fieldset.parts["[data-photo-picker]"];
    const add = fieldset.parts["[data-photo-add]"];
    const error = fieldset.parts["[data-photo-error]"];
    const choose = (...files) => {
      picker.files = files;
      picker.listeners.change();
    };
    const part = (n, selector) => slots[n].parts[selector];
    const names = () =>
      slots.map((slot) => slot.parts["[data-photo-file]"].files.map((f) => f.name)[0]);
    const setAlt = (n, alt) => {
      part(n, "[data-photo-alt]").value = alt;
      part(n, "[data-photo-alt]").listeners.input();
    };
    // Puts the cursor at `at` in a focused Body
    const cursor = (at) => {
      c.note.listeners.focus();
      c.note.setSelectionRange(at, at);
    };
    return { ...c, slots, fieldset, url, picker, add, error, choose, part, names, setAlt, cursor };
  }

  it("hides the plain inputs behind Add photo, which opens the picker", () => {
    const { fieldset, add, picker } = setup();
    expect(fieldset.classList.contains("is-enhanced")).toBe(true);
    expect(add.disabled).toBe(false);
    expect(add.label.textContent).toBe("Add photo");
    add.listeners.click();
    expect(picker.clicks).toBe(1);
  });

  it("puts each chosen photo into the next free slot, as a row with a thumbnail and name", () => {
    const { choose, names, part, slots, picker, url } = setup();
    choose(photo("a.jpg"), photo("b.png"));
    expect(names()).toEqual(["a.jpg", "b.png", undefined, undefined]);
    expect(slots[0].classList.contains("is-filled")).toBe(true);
    expect(slots[2].classList.contains("is-filled")).toBe(false);
    expect(part(1, "[data-photo-name]").textContent).toBe("b.png");
    expect(part(1, "[data-photo-thumb]").src).toMatch(/^blob:/);
    expect(url.live.size).toBe(2);
    // No alt text yet
    expect(part(0, "[data-alt-warning]").hidden).toBe(false);
    // The picker is emptied so the same file can be chosen again
    expect(picker.files).toEqual([]);
  });

  it("stops at 4 photos and says so on the disabled button", () => {
    const { choose, names, add } = setup();
    choose(photo("1.jpg"), photo("2.jpg"), photo("3.jpg"));
    expect(add.disabled).toBe(false);
    choose(photo("4.jpg"), photo("5.jpg"));
    expect(names()).toEqual(["1.jpg", "2.jpg", "3.jpg", "4.jpg"]);
    expect(add.disabled).toBe(true);
    expect(add.label.textContent).toBe("4 photos is the limit");
  });

  it("refuses a photo over 10 MB, or past 30 MB together, with the server's message", () => {
    const { choose, names, error } = setup();
    const message = "Photos must be 10 MB or smaller each, and 30 MB together.";
    choose(photo("big.jpg", 10 * MB + 1), photo("ok.jpg", 9 * MB));
    expect(names()).toEqual(["ok.jpg", undefined, undefined, undefined]);
    expect(error.textContent).toBe(message);

    // 9 + 10 + 10 MB fit; 2 MB more would pass 30 MB together
    choose(photo("two.jpg", 10 * MB), photo("three.jpg", 10 * MB));
    expect(error.textContent).toBe("");
    choose(photo("over.jpg", 2 * MB));
    expect(names()).toEqual(["ok.jpg", "two.jpg", "three.jpg", undefined]);
    expect(error.textContent).toBe(message);

    choose(photo("small.jpg", MB));
    expect(names()).toEqual(["ok.jpg", "two.jpg", "three.jpg", "small.jpg"]);
    expect(error.textContent).toBe("");
  });

  it("Remove clears the slot, revokes its thumbnail and frees it for the next photo", () => {
    const { choose, names, part, slots, add, url } = setup();
    choose(photo("1.jpg"), photo("2.jpg"), photo("3.jpg"), photo("4.jpg"));
    part(1, "[data-photo-alt]").value = "A dog";
    const thumb = part(1, "[data-photo-thumb]").src;

    part(1, "[data-photo-remove]").listeners.click();
    expect(names()).toEqual(["1.jpg", undefined, "3.jpg", "4.jpg"]);
    expect(slots[1].classList.contains("is-filled")).toBe(false);
    expect(part(1, "[data-photo-alt]").value).toBe("");
    expect(part(1, "[data-photo-name]").textContent).toBe("");
    expect(url.live.has(thumb)).toBe(false);
    expect(add.disabled).toBe(false);
    expect(add.label.textContent).toBe("Add photo");

    choose(photo("5.jpg"));
    expect(names()).toEqual(["1.jpg", "5.jpg", "3.jpg", "4.jpg"]);
    expect(add.disabled).toBe(true);
  });

  describe("photo references in the Body", () => {
    it("go at the end, each on its own line, when the Body was never focused", () => {
      const { choose, note, count } = setup({ note: "Hello." });
      choose(photo("a.jpg"));
      expect(note.value).toBe("Hello.\n\n![](photo:1)\n\n");
      expect(note.selectionStart).toBe(note.value.length);
      // Counted and sized as if typed
      expect(count.textContent).toBe(`${note.value.length} characters`);

      choose(photo("b.jpg"), photo("c.jpg"));
      expect(note.value).toBe("Hello.\n\n![](photo:1)\n\n![](photo:2)\n\n![](photo:3)\n\n");
    });

    it("go into an empty Body without blank lines before them", () => {
      const { choose, note } = setup();
      choose(photo("a.jpg"));
      expect(note.value).toBe("![](photo:1)\n\n");
    });

    it("go at the cursor with a blank line either side, and the cursor ends up after", () => {
      const { choose, note, cursor } = setup({ note: "Before.\nAfter." });
      cursor("Before.".length);
      choose(photo("a.jpg"));
      expect(note.value).toBe("Before.\n\n![](photo:1)\n\nAfter.");
      expect(note.value.slice(note.selectionStart)).toBe("After.");

      // Writing carries on there, so the next photo follows the first
      choose(photo("b.jpg"));
      expect(note.value).toBe("Before.\n\n![](photo:1)\n\n![](photo:2)\n\nAfter.");

      // A selection is replaced, mid-line text is split onto its own lines
      note.value = "One two three";
      note.setSelectionRange(4, 7);
      choose(photo("c.jpg"));
      expect(note.value).toBe("One\n\n![](photo:3)\n\nthree");
    });

    it("take the alt text, on one line and without brackets, and keep the cursor", () => {
      const { choose, note, setAlt, cursor } = setup({ note: "Intro." });
      choose(photo("a.jpg"));
      note.value += "Outro.";
      cursor(note.value.length);

      setAlt(0, "A [cat]\non a wall");
      expect(note.value).toBe("Intro.\n\n![A cat on a wall](photo:1)\n\nOutro.");
      expect(note.selectionStart).toBe(note.value.length);

      // Wherever the writer moved it, and however many times it is there
      note.value = "![x](photo:1) first, then ![](photo:1)";
      setAlt(0, "Cat");
      expect(note.value).toBe("![Cat](photo:1) first, then ![Cat](photo:1)");
    });

    it("start with the alt text already typed for that slot", () => {
      const { choose, note } = setup({ alts: ["A dog"] });
      choose(photo("a.jpg"));
      expect(note.value).toBe("![A dog](photo:1)\n\n");
    });

    it("go when the photo is removed, with the blank lines around them", () => {
      const { choose, note, part } = setup({ note: "Before." });
      choose(photo("a.jpg"), photo("b.jpg"));
      note.value += "After.";
      expect(note.value).toBe("Before.\n\n![](photo:1)\n\n![](photo:2)\n\nAfter.");

      part(0, "[data-photo-remove]").listeners.click();
      expect(note.value).toBe("Before.\n\n![](photo:2)\n\nAfter.");

      // Moved into a sentence by the writer, it goes from there
      note.value = "See ![](photo:2) here.";
      part(1, "[data-photo-remove]").listeners.click();
      expect(note.value).toBe("See here.");
    });

    it("are reused when photos lost on a re-render are added again", () => {
      // The page kept the Body and the alt texts, not the files
      const kept = "Intro.\n\n![Old text](photo:1)\n\nEnd.";
      const { choose, note } = setup({ note: kept, alts: ["A cat"] });
      choose(photo("a.jpg"));
      expect(note.value).toBe("Intro.\n\n![A cat](photo:1)\n\nEnd.");

      // A slot without a reference still gets one
      choose(photo("b.jpg"));
      expect(note.value).toBe("Intro.\n\n![A cat](photo:1)\n\nEnd.\n\n![](photo:2)\n\n");
    });

    it("aren't counted against the networks' limits", () => {
      const { choose, counters, setAlt } = setup({ note: "Hi.", counters: [MASTODON, BLUESKY] });
      choose(photo("a.jpg"));
      setAlt(0, "a long description of the photo");
      expect(counters[0].textContent).toBe("Mastodon 3 / 450");
      expect(counters[1].textContent).toBe("Bluesky 3 / 300");
    });
  });
});

// The data attributes views/index.pug renders from util/postLimits.js
const MASTODON = { counter: "Mastodon", limit: "450", unit: "characters" };
const BLUESKY = { counter: "Bluesky", limit: "300", unit: "graphemes" };

describe("composer counters", () => {
  it("updates the plain count alone when no network is connected", () => {
    const { type, count, counters } = composer([]);
    type("Hello");
    expect(count.textContent).toBe("5 characters");
    expect(counters).toEqual([]);
  });

  it("counts each network as the user types, an emoji as one Bluesky grapheme", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("👍🏽🇬🇷 hello");
    const [mastodon, bluesky] = counters;
    expect(mastodon.textContent).toBe("Mastodon 14 / 450");
    expect(bluesky.textContent).toBe("Bluesky 8 / 300");
    expect(bluesky.classList.contains("is-over")).toBe(false);
  });

  it("counts line breaks as the form submits them (CRLF) for Mastodon", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("a\nb");
    expect(counters[0].textContent).toBe("Mastodon 4 / 450");
    expect(counters[1].textContent).toBe("Bluesky 3 / 300");
  });

  it("leaves photo references out, the way the server's stripPhotoRefs does", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("Hi.\n\n![a long alt text](photo:1)\n\nYo.");
    // "Hi.\r\n\r\nYo."
    expect(counters[0].textContent).toBe("Mastodon 10 / 450");
    expect(counters[1].textContent).toBe("Bluesky 8 / 300");

    const samples = [
      "![a](photo:1)\n\nHello.",
      "Hello.\n\n![a](photo:1)\n",
      "Hello.\n\n\n![a](photo:1)\n\n\n![b](photo:2)\n\nWorld.",
      "Line one\n![a](photo:1)\nline two",
      "See ![a](photo:1) here and ![b](photo:2)",
      "A.\n\n\nB.\n\n![a](photo:1)",
      "Not ![x](https://e.example/photo:2) a reference",
    ];
    for (const sample of samples) {
      type(sample);
      const [server] = noteCounters(sample, ["Bluesky"]);
      expect(counters[1].textContent).toBe(`Bluesky ${server.count} / 300`);
      expect(counters[0].textContent).toBe(
        `Mastodon ${stripPhotoRefs(sample).replace(/\n/g, "\r\n").length} / 450`,
      );
    }
  });

  it("warns past a limit and clears the warning when the note is short again", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("😀".repeat(301));
    const [mastodon, bluesky] = counters;
    expect(mastodon.textContent).toBe("Mastodon 602 / 450 · will be shortened");
    expect(mastodon.classList.contains("is-over")).toBe(true);
    expect(bluesky.textContent).toBe("Bluesky 301 / 300 · will be shortened");
    expect(bluesky.classList.contains("is-over")).toBe(true);

    type("😀".repeat(300));
    expect(bluesky.textContent).toBe("Bluesky 300 / 300");
    expect(bluesky.classList.contains("is-over")).toBe(false);
  });
});
