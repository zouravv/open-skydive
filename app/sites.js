// Open well-known sites and their searches directly instead of asking a model
// to find the address bar. Other addresses are reviewed like any model action.
const sites = {
  youtube: ["https://www.youtube.com/", "results?search_query="],
  google: ["https://www.google.com/", "search?q="],
  gmail: ["https://mail.google.com/", "mail/u/0/#search/"],
  "google maps": ["https://www.google.com/maps/", "search/"],
  "google drive": ["https://drive.google.com/", "drive/search?q="],
  "google docs": ["https://docs.google.com/document/"],
  "google sheets": ["https://docs.google.com/spreadsheets/"],
  "google calendar": ["https://calendar.google.com/"],
  github: ["https://github.com/", "search?q="],
  wikipedia: ["https://en.wikipedia.org/", "w/index.php?search="],
  reddit: ["https://www.reddit.com/", "search/?q="],
  amazon: ["https://www.amazon.com/", "s?k="],
  linkedin: ["https://www.linkedin.com/", "search/results/all/?keywords="],
  netflix: ["https://www.netflix.com/", "search?q="],
  instagram: ["https://www.instagram.com/"],
  facebook: ["https://www.facebook.com/"],
  twitter: ["https://x.com/", "search?q="],
  x: ["https://x.com/", "search?q="],
  chatgpt: ["https://chatgpt.com/"],
  claude: ["https://claude.ai/"],
  "youtube music": ["https://music.youtube.com/", "search?q="],
  "whatsapp web": ["https://web.whatsapp.com/"],
  bing: ["https://www.bing.com/", "search?q="],
  pinterest: ["https://www.pinterest.com/", "search/pins/?q="],
  "stack overflow": ["https://stackoverflow.com/", "search?q="],
};
const names = {
  maps: "google maps",
  drive: "google drive",
  docs: "google docs",
  sheets: "google sheets",
  "chat gpt": "chatgpt",
  "you tube": "youtube",
  "git hub": "github",
  "the web": "google",
  "the internet": "google",
  online: "google",
};
const siteName = (name) => {
  const text = name
    .trim()
    .toLowerCase()
    .replace(/^(?:the )(?=.+ (?:website|site|homepage)$)/, "")
    .replace(/(?: website| site| homepage|\.com)$/, "");
  const known = Object.hasOwn(names, text) ? names[text] : text;
  return Object.hasOwn(sites, known) ? known : null;
};
// A query can carry text from the screen, so only a site's own search counts.
const trusted = (href) => {
  const url = new URL(href);
  return Object.values(sites).some(
    ([home, find]) =>
      new URL(home).hostname === url.hostname &&
      url.protocol === "https:" &&
      ((!url.search && !url.hash) || (find && href.startsWith(home + find))),
  );
};

// Public web pages only. Local devices, sign-in details and other protocols
// must never open from a model reply.
function address(text) {
  if (!/^https?:\/\//i.test(text) || text.length > 2000) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (
    url.username ||
    url.password ||
    url.port ||
    !/\.[a-z][a-z0-9-]*[a-z0-9]$/i.test(url.hostname) ||
    /\.(?:local|localhost|internal|lan|home|arpa)$/i.test(url.hostname)
  )
    return null;
  return url.href;
}
const bare =
  /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|ai|app|co|in|uk|us|edu|gov|me|tv|info|gg|xyz|ca|au|de|fr|eu|store|shop|blog)(?:\/[^\s]*)?$/i;

const open = (url) => ({ action: "open", text: url });
const search = (name, words) =>
  sites[name]?.[1] && words.trim()
    ? open(sites[name][0] + sites[name][1] + encodeURIComponent(words.trim()))
    : undefined;

// `previous` is the page this same request just opened, so "open YouTube and
// search for lofi" needs no model.
function website(text, previous) {
  const go =
    /^(?:open(?: up)?|go to|launch|visit|take me to|bring up) (.+)$/i.exec(
      text,
    );
  if (go) {
    const name = siteName(go[1]);
    if (name) return open(sites[name][0]);
    if (bare.test(go[1]) && address("https://" + go[1]))
      return open(address("https://" + go[1]));
  }
  let found = /^search (?:on )?(.+?) for (.+)$/i.exec(text);
  let step = found && search(siteName(found[1]), found[2]);
  if (step) return step;
  found = /^(?:search|look)(?: up)?(?: for)? (.+) on (.+)$/i.exec(text);
  step = found && search(siteName(found[2]), found[1]);
  if (step) return step;
  found = /^google (?!maps|drive|docs|sheets|calendar|chrome)(.+)$/i.exec(text);
  if (found) return search("google", found[1]);
  found = /^(?:search(?: for)?|look up) (.+)$/i.exec(text);
  if (found && previous?.action === "open") {
    const name = Object.keys(sites).find((k) => sites[k][0] === previous.text);
    if (name) return search(name, found[1]);
  }
}
module.exports = { website, address, trusted, sites };
