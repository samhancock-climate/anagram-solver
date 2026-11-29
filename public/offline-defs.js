// "Save definitions for offline use": fetches every definition block once so the service worker keeps them.
// (Word lists are saved automatically when the app is idle; definitions are ~20 MB, so the user chooses.)

const KEY = "aw.defs.saved"; // the data build date whose definitions are all saved
const CONCURRENCY = 6;

export function initOfflineDefs({ store }) {
  const $ = (id) => document.getElementById(id);
  let meta = null;
  let busy = false;
  const mb = (bytes) => Math.max(1, Math.round(bytes / 1048576));
  const getMeta = async () => (meta ||= await fetch("data/meta.json").then((r) => (r.ok ? r.json() : null)).catch(() => null));

  async function refresh() {
    const m = await getMeta();
    const btn = $("offlineBtn");
    $("offlineBar").hidden = true;
    if (!m?.defs) { $("offlineText").textContent = "Definition details aren't available right now."; btn.hidden = true; return; }
    const saved = store.get(KEY, null);
    if (saved === m.built) {
      $("offlineText").textContent = `All definitions are saved on this device (word data from ${m.built}), so they work without a connection.`;
      btn.hidden = true;
      return;
    }
    $("offlineText").textContent = saved
      ? `A newer set of definitions is available (about ${mb(m.defs.compressedBytes)} MB).`
      : `Definitions are fetched as you look at words, and kept for next time. To have every one available without a connection, save them now: about ${mb(m.defs.compressedBytes)} MB, once.`;
    btn.textContent = saved ? "Update offline definitions" : "Save definitions for offline use";
    btn.hidden = false;
    btn.disabled = false;
  }

  async function download() {
    if (busy) return;
    const m = await getMeta();
    if (!m?.defs) return;
    busy = true;
    const urls = Object.entries(m.defs.blocks).flatMap(([len, n]) =>
      Array.from({ length: n }, (_, b) => `data/defs/${String(len).padStart(2, "0")}/${String(b).padStart(3, "0")}.txt`));
    const bar = $("offlineBar");
    $("offlineBtn").disabled = true;
    bar.hidden = false;
    bar.max = urls.length;
    bar.value = 0;
    let done = 0;
    let failed = 0;
    const next = urls.slice();
    const worker = async () => {
      for (let url = next.shift(); url; url = next.shift()) {
        try { const r = await fetch(url); if (!r.ok) throw new Error(url); await r.arrayBuffer(); } catch { failed++; }
        bar.value = ++done;
        $("offlineText").textContent = `Saving definitions… ${done.toLocaleString()} of ${urls.length.toLocaleString()}`;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    busy = false;
    if (failed) {
      $("offlineText").textContent = `${failed} of ${urls.length} files couldn't be saved. Check your connection and try again; what was saved is kept.`;
      $("offlineBtn").disabled = false;
      bar.hidden = true;
      return;
    }
    store.set(KEY, m.built);
    refresh();
  }

  $("offlineBtn").addEventListener("click", download);
  refresh();
  return { refresh };
}
