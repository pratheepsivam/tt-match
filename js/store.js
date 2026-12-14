/* TT Match phone app - saving on the phone (IndexedDB): matches and their video pieces.
 * Everything stays on the phone; nothing is uploaded anywhere. */
(function (root) {
  "use strict";
  const DBN = "tt-match", VER = 1;
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DBN, VER);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("matches")) db.createObjectStore("matches", { keyPath: "id" });
        if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode), s = t.objectStore(store);
      let out;
      const req = fn(s);
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("storage aborted"));
    });
  }
  const Store = {
    putMatch: (m) => tx("matches", "readwrite", (s) => s.put(JSON.parse(JSON.stringify(m)))),
    getMatch: (id) => tx("matches", "readonly", (s) => s.get(id)),
    allMatches: () => tx("matches", "readonly", (s) => s.getAll()),
    delMatch: (id) => tx("matches", "readwrite", (s) => s.delete(id)),
    putFile: (key, blob) => tx("files", "readwrite", (s) => s.put(blob, key)),
    getFile: (key) => tx("files", "readonly", (s) => s.get(key)),
    delFile: (key) => tx("files", "readwrite", (s) => s.delete(key)),
    async estimate() {
      if (!navigator.storage || !navigator.storage.estimate) return null;
      try { return await navigator.storage.estimate(); } catch (e) { return null; }
    },
    async persist() {
      if (!navigator.storage || !navigator.storage.persist) return false;
      try { return await navigator.storage.persist(); } catch (e) { return false; }
    },
  };
  root.TTStore = Store;
})(typeof self !== "undefined" ? self : this);
