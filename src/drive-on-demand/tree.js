'use strict';

/**
 * Arborescence de My Drive pour les emplacements à la demande de Windows et Linux
 * (docs/drive-on-demand.md). Pur : testable sans réseau ni système de fichiers.
 *
 * Une entrée : { id, parentId, name, isDir, fileId?, size?, mtime? }. `id` = `folder:<id>` ou
 * `file:<refId>` ; la racine a l'id `root`. `name` est déjà utilisable sur l'OS et unique dans
 * son dossier (casse ignorée).
 */

const ROOT_ID = 'root';
const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// Interdits sous Windows (et `/` partout) ; les mêmes noms sur Linux pour un arbre identique.
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g;

/** Même règle que `sanitizeSegment` du portail. Null si le nom est inutilisable. */
function sanitizeName(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.normalize('NFC').replace(FORBIDDEN, '_').trim();
  s = s.replace(/[. ]+$/, '');
  if (!s || s === '.' || s === '..') return null;
  if (RESERVED_WINDOWS.test(s)) s = `_${s}`;
  if (s.length > 200) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
    s = s.slice(0, 200 - ext.length) + ext;
  }
  return s;
}

function withSuffix(name, suffix) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name} (${suffix})`;
  return `${name.slice(0, dot)} (${suffix})${name.slice(dot)}`;
}

/**
 * Construit l'arbre depuis le relevé de dossiers (`folders` : [{ id, parentId, name }],
 * `files` : [{ refId, folderId, fileId, fileName, size?, updatedAt? }], racine = `rootFolderId`).
 * Doublons de nom dans un dossier : le second garde un suffixe stable (fin de son id).
 */
function buildTree({ rootFolderId, folders, files }) {
  const entries = new Map();
  entries.set(ROOT_ID, { id: ROOT_ID, parentId: null, name: '', isDir: true });
  const folderKey = (id) => (id === rootFolderId ? ROOT_ID : `folder:${id}`);
  const taken = new Map(); // parentId → Set(nom en minuscules)
  const claim = (parentId, name, id) => {
    if (!taken.has(parentId)) taken.set(parentId, new Set());
    const set = taken.get(parentId);
    let candidate = name;
    if (set.has(candidate.toLowerCase())) candidate = withSuffix(name, id.slice(-6));
    let n = 2;
    while (set.has(candidate.toLowerCase())) candidate = withSuffix(name, `${id.slice(-6)}-${n++}`);
    set.add(candidate.toLowerCase());
    return candidate;
  };
  const byId = (a, b) => (a.id || a.refId).localeCompare(b.id || b.refId);
  for (const f of [...folders].sort(byId)) {
    const name = sanitizeName(f.name);
    if (!name || f.id === rootFolderId) continue;
    entries.set(folderKey(f.id), { id: folderKey(f.id), parentId: folderKey(f.parentId), name, isDir: true });
  }
  // Noms des dossiers d'abord (un fichier qui porte le nom d'un dossier prend le suffixe).
  for (const e of [...entries.values()].filter((x) => x.parentId)) e.name = claim(e.parentId, e.name, e.id);
  for (const f of [...files].sort(byId)) {
    const name = sanitizeName(f.fileName);
    if (!name || !f.fileId) continue;
    const parentId = folderKey(f.folderId);
    if (!entries.has(parentId)) continue;
    const id = `file:${f.refId}`;
    const mtime = f.updatedAt ? Date.parse(f.updatedAt) : NaN;
    entries.set(id, {
      id,
      parentId,
      name: claim(parentId, name, f.refId),
      isDir: false,
      fileId: f.fileId,
      size: Number.isFinite(f.size) && f.size >= 0 ? f.size : null,
      mtime: Number.isFinite(mtime) ? mtime : null,
    });
  }
  // Dossier dont le parent n'a pas été relevé : écarté avec son contenu.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, e] of entries) {
      if (e.parentId && !entries.has(e.parentId)) {
        entries.delete(id);
        changed = true;
      }
    }
  }
  return entries;
}

/** Chemin relatif (segments) d'une entrée. */
function pathOf(entries, id) {
  const segs = [];
  let cur = entries.get(id);
  while (cur && cur.parentId) {
    segs.unshift(cur.name);
    cur = entries.get(cur.parentId);
  }
  return segs;
}

/**
 * Différence entre deux arbres : `added` (parents d'abord), `moved` (chemin ou nom changé),
 * `updated` (nouvelle version du contenu), `removed` (enfants d'abord).
 */
function diffTrees(prev, next) {
  const depth = (entries, id) => pathOf(entries, id).length;
  const added = [];
  const moved = [];
  const updated = [];
  const removed = [];
  for (const [id, e] of next) {
    if (id === ROOT_ID) continue;
    const old = prev.get(id);
    if (!old) {
      added.push(e);
      continue;
    }
    const from = pathOf(prev, id).join('/');
    const to = pathOf(next, id).join('/');
    if (from !== to) moved.push({ entry: e, from: pathOf(prev, id), to: pathOf(next, id) });
    if (!e.isDir && old.fileId !== e.fileId) updated.push(e);
  }
  for (const [id, e] of prev) if (id !== ROOT_ID && !next.has(id)) removed.push({ entry: e, path: pathOf(prev, id) });
  added.sort((a, b) => depth(next, a.id) - depth(next, b.id));
  moved.sort((a, b) => a.to.length - b.to.length);
  removed.sort((a, b) => b.path.length - a.path.length);
  return { added, moved, updated, removed };
}

/**
 * Amène l'emplacement sur disque (Windows) de l'état `live` (ce qui est réellement posé) à `next`.
 * `ops` agit sur le disque et rend vrai en cas de succès : `remove(segs, entry)`,
 * `rename(fromSegs, toSegs, entry)`, `create(parentSegs, entry)`, `update(segs, entry)`.
 * Rend le nouvel état réel : un échec reste dans l'écart et sera repris au relevé suivant.
 *
 * Ordre : fichiers retirés ; puis, parents d'abord, chaque entrée mise à sa place (déplacée,
 * créée, mise à jour), une place occupée par une autre entrée encore à déplacer étant libérée
 * par un nom provisoire ; enfin dossiers retirés, plus profonds d'abord (vides à ce moment-là).
 */
async function reconcile(liveIn, next, ops) {
  const live = new Map([...liveIn].map(([id, e]) => [id, { ...e }]));
  if (!live.has(ROOT_ID)) live.set(ROOT_ID, { id: ROOT_ID, parentId: null, name: '', isDir: true });
  const depth = (entries, id) => pathOf(entries, id).length;
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();

  for (const [id, e] of [...live]) {
    if (id === ROOT_ID || next.has(id) || e.isDir) continue;
    if (await ops.remove(pathOf(live, id), e)) live.delete(id);
  }

  const occupant = (parentId, name, exceptId) => {
    for (const [id, e] of live) if (id !== exceptId && e.parentId === parentId && same(e.name, name)) return id;
    return null;
  };
  const free = async (parentId, name, forId) => {
    const other = occupant(parentId, name, forId);
    if (!other) return true;
    const o = live.get(other);
    const target = next.get(other);
    // Occupant qui reste là : rien à faire (nom en double déjà résolu par `buildTree`).
    if (target && target.parentId === o.parentId && target.name === o.name) return false;
    const temp = `${o.name} (lasco-${other.slice(-6)})`;
    if (!(await ops.rename(pathOf(live, other), [...pathOf(live, o.parentId), temp], o))) return false;
    o.name = temp;
    return true;
  };

  const order = [...next.values()].filter((e) => e.id !== ROOT_ID).sort((a, b) => depth(next, a.id) - depth(next, b.id));
  for (const e of order) {
    if (!live.has(e.parentId)) continue; // parent pas encore posé (échec plus haut)
    const cur = live.get(e.id);
    if (cur) {
      if (cur.parentId !== e.parentId || cur.name !== e.name) {
        if (!(await free(e.parentId, e.name, e.id))) continue;
        if (!(await ops.rename(pathOf(live, e.id), [...pathOf(live, e.parentId), e.name], e))) continue;
        cur.parentId = e.parentId;
        cur.name = e.name;
      }
      if (!e.isDir && (cur.fileId !== e.fileId || cur.size !== e.size)) {
        if (await ops.update(pathOf(live, e.id), e)) Object.assign(cur, e);
      }
      continue;
    }
    if (!(await free(e.parentId, e.name, e.id))) continue;
    if (await ops.create(pathOf(live, e.parentId), e)) live.set(e.id, { ...e });
  }

  const dirs = [...live.values()].filter((e) => e.id !== ROOT_ID && !next.has(e.id));
  dirs.sort((a, b) => depth(live, b.id) - depth(live, a.id));
  for (const e of dirs) if (await ops.remove(pathOf(live, e.id), e)) live.delete(e.id);
  return live;
}

/** Arbre → liste à plat (parents d'abord), pour l'enregistrer ou le servir. */
function flattenTree(entries) {
  const out = [];
  const walk = (parentId, prefix) => {
    const kids = [...entries.values()].filter((e) => e.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of kids) {
      const p = `${prefix}/${e.name}`;
      out.push({ ...e, path: p });
      if (e.isDir) walk(e.id, p);
    }
  };
  walk(ROOT_ID, '');
  return out;
}

function treeFromList(list) {
  const entries = new Map([[ROOT_ID, { id: ROOT_ID, parentId: null, name: '', isDir: true }]]);
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.parentId !== 'string' || typeof raw.name !== 'string') continue;
    if (!entries.has(raw.parentId) || sanitizeName(raw.name) !== raw.name) continue;
    entries.set(raw.id, {
      id: raw.id,
      parentId: raw.parentId,
      name: raw.name,
      isDir: raw.isDir === true,
      fileId: typeof raw.fileId === 'string' ? raw.fileId : undefined,
      size: Number.isFinite(raw.size) ? raw.size : null,
      mtime: Number.isFinite(raw.mtime) ? raw.mtime : null,
    });
  }
  return entries;
}

module.exports = { ROOT_ID, sanitizeName, buildTree, pathOf, diffTrees, reconcile, flattenTree, treeFromList };
