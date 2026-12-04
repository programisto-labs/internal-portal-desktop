// Lasco Desktop — My Drive à la demande sous Linux (docs/drive-on-demand.md).
// Système de fichiers FUSE en lecture seule : l'arbre est tenu ici (setTree), l'ouverture d'un
// fichier pas encore téléchargé demande son contenu au processus principal (hydrate), qui le
// télécharge dans un cache et rend le chemin. N-API : ABI stable, chargé par Electron.
#define FUSE_USE_VERSION 31
#define _GNU_SOURCE
#include <fuse3/fuse.h>
#include <node_api.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

// ---------- Arbre ----------

typedef struct Node {
  char *path;      // "/a/b.txt" (racine "/")
  char *name;      // dernier segment
  char *id;        // identifiant Lasco (file:<refId>), rendu à JS pour hydrater
  int is_dir;
  int64_t size;    // -1 : inconnue
  int64_t mtime;   // secondes
  struct Node **children;
  size_t nchildren;
  size_t capchildren;
  struct Node *next; // chaîne du tableau de hachage
} Node;

typedef struct {
  Node **buckets;
  size_t nbuckets;
  Node *root;
} Tree;

static pthread_rwlock_t tree_lock = PTHREAD_RWLOCK_INITIALIZER;
static Tree *tree = NULL;

static uint64_t hash_str(const char *s) {
  uint64_t h = 1469598103934665603ULL;
  for (; *s; s++) { h ^= (unsigned char)*s; h *= 1099511628211ULL; }
  return h;
}

static Node *tree_get(Tree *t, const char *path) {
  if (!t) return NULL;
  for (Node *n = t->buckets[hash_str(path) % t->nbuckets]; n; n = n->next)
    if (strcmp(n->path, path) == 0) return n;
  return NULL;
}

static void tree_free(Tree *t) {
  if (!t) return;
  for (size_t i = 0; i < t->nbuckets; i++) {
    Node *n = t->buckets[i];
    while (n) {
      Node *nx = n->next;
      free(n->path); free(n->name); free(n->id); free(n->children); free(n);
      n = nx;
    }
  }
  free(t->buckets);
  free(t);
}

static Node *tree_add(Tree *t, const char *path, const char *id, int is_dir, int64_t size, int64_t mtime) {
  Node *n = calloc(1, sizeof(Node));
  n->path = strdup(path);
  const char *slash = strrchr(path, '/');
  n->name = strdup(slash ? slash + 1 : path);
  n->id = strdup(id ? id : "");
  n->is_dir = is_dir; n->size = size; n->mtime = mtime;
  uint64_t b = hash_str(path) % t->nbuckets;
  n->next = t->buckets[b];
  t->buckets[b] = n;
  return n;
}

static void add_child(Node *parent, Node *child) {
  if (parent->nchildren == parent->capchildren) {
    parent->capchildren = parent->capchildren ? parent->capchildren * 2 : 8;
    parent->children = realloc(parent->children, parent->capchildren * sizeof(Node *));
  }
  parent->children[parent->nchildren++] = child;
}

// ---------- Demandes de contenu (FUSE → JS) ----------

#define MAX_REQS 256
typedef struct {
  int used;
  int done;
  int err;
  char path[4096];
  pthread_cond_t cond;
} Req;

static Req reqs[MAX_REQS];
static pthread_mutex_t req_lock = PTHREAD_MUTEX_INITIALIZER;
static napi_threadsafe_function hydrate_tsfn = NULL;

typedef struct { int slot; char *id; } HydrateCall;

static void call_hydrate(napi_env env, napi_value js_cb, void *ctx, void *data) {
  HydrateCall *c = data;
  if (env && js_cb) {
    napi_value args[2], undef;
    napi_create_int32(env, c->slot, &args[0]);
    napi_create_string_utf8(env, c->id, NAPI_AUTO_LENGTH, &args[1]);
    napi_get_undefined(env, &undef);
    napi_call_function(env, undef, js_cb, 2, args, NULL);
  }
  free(c->id);
  free(c);
}

/// Demande le contenu de `id` à JS et attend le chemin du cache (10 min au plus).
static int hydrate(const char *id, char *out, size_t outlen) {
  if (!hydrate_tsfn) return -EIO;
  pthread_mutex_lock(&req_lock);
  int slot = -1;
  for (int i = 0; i < MAX_REQS; i++) if (!reqs[i].used) { slot = i; break; }
  if (slot < 0) { pthread_mutex_unlock(&req_lock); return -EAGAIN; }
  Req *r = &reqs[slot];
  r->used = 1; r->done = 0; r->err = 0; r->path[0] = 0;
  pthread_mutex_unlock(&req_lock);

  HydrateCall *c = malloc(sizeof(HydrateCall));
  c->slot = slot; c->id = strdup(id);
  if (napi_call_threadsafe_function(hydrate_tsfn, c, napi_tsfn_blocking) != napi_ok) {
    free(c->id); free(c);
    pthread_mutex_lock(&req_lock); r->used = 0; pthread_mutex_unlock(&req_lock);
    return -EIO;
  }
  struct timespec deadline;
  clock_gettime(CLOCK_REALTIME, &deadline);
  deadline.tv_sec += 600;
  pthread_mutex_lock(&req_lock);
  int rc = 0;
  while (!r->done && rc != ETIMEDOUT) rc = pthread_cond_timedwait(&r->cond, &req_lock, &deadline);
  int err = r->done ? r->err : -ETIMEDOUT;
  if (r->done && !err) snprintf(out, outlen, "%s", r->path);
  r->used = 0;
  pthread_mutex_unlock(&req_lock);
  return err;
}

// ---------- Opérations FUSE ----------

static void fill_stat(const Node *n, struct stat *st) {
  memset(st, 0, sizeof(*st));
  st->st_uid = getuid();
  st->st_gid = getgid();
  st->st_mtime = n->mtime > 0 ? n->mtime : time(NULL);
  st->st_ctime = st->st_mtime;
  st->st_atime = st->st_mtime;
  if (n->is_dir) {
    st->st_mode = S_IFDIR | 0555;
    st->st_nlink = 2;
  } else {
    st->st_mode = S_IFREG | 0444;
    st->st_nlink = 1;
    st->st_size = n->size > 0 ? n->size : 0;
  }
}

static int op_getattr(const char *path, struct stat *st, struct fuse_file_info *fi) {
  (void)fi;
  pthread_rwlock_rdlock(&tree_lock);
  Node *n = tree_get(tree, path);
  if (n) fill_stat(n, st);
  pthread_rwlock_unlock(&tree_lock);
  return n ? 0 : -ENOENT;
}

static int op_readdir(const char *path, void *buf, fuse_fill_dir_t filler, off_t off, struct fuse_file_info *fi,
                      enum fuse_readdir_flags flags) {
  (void)off; (void)fi; (void)flags;
  pthread_rwlock_rdlock(&tree_lock);
  Node *n = tree_get(tree, path);
  if (!n || !n->is_dir) { pthread_rwlock_unlock(&tree_lock); return n ? -ENOTDIR : -ENOENT; }
  filler(buf, ".", NULL, 0, 0);
  filler(buf, "..", NULL, 0, 0);
  for (size_t i = 0; i < n->nchildren; i++) {
    struct stat st;
    fill_stat(n->children[i], &st);
    filler(buf, n->children[i]->name, &st, 0, 0);
  }
  pthread_rwlock_unlock(&tree_lock);
  return 0;
}

static int op_open(const char *path, struct fuse_file_info *fi) {
  if ((fi->flags & O_ACCMODE) != O_RDONLY) return -EROFS;
  char id[512];
  pthread_rwlock_rdlock(&tree_lock);
  Node *n = tree_get(tree, path);
  int is_dir = n ? n->is_dir : 0;
  int unknown_size = n ? n->size < 0 : 0;
  if (n) snprintf(id, sizeof(id), "%s", n->id);
  pthread_rwlock_unlock(&tree_lock);
  if (!n) return -ENOENT;
  if (is_dir) return -EISDIR;
  char cache[4096];
  int err = hydrate(id, cache, sizeof(cache));
  if (err) return err;
  int fd = open(cache, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return -errno;
  fi->fh = (uint64_t)fd;
  // Taille inconnue : le noyau croirait le fichier vide ; on lit alors jusqu'à la fin réelle.
  if (unknown_size) fi->direct_io = 1;
  else fi->keep_cache = 1;
  return 0;
}

static int op_read(const char *path, char *buf, size_t size, off_t off, struct fuse_file_info *fi) {
  (void)path;
  ssize_t r = pread((int)fi->fh, buf, size, off);
  return r < 0 ? -errno : (int)r;
}

static int op_release(const char *path, struct fuse_file_info *fi) {
  (void)path;
  close((int)fi->fh);
  return 0;
}

static int op_statfs(const char *path, struct statvfs *st) {
  (void)path;
  memset(st, 0, sizeof(*st));
  st->f_bsize = 4096;
  st->f_frsize = 4096;
  st->f_namemax = 255;
  return 0;
}

static void *op_init(struct fuse_conn_info *conn, struct fuse_config *cfg) {
  (void)conn;
  cfg->kernel_cache = 0;
  cfg->entry_timeout = 1.0;
  cfg->attr_timeout = 1.0;
  return NULL;
}

static const struct fuse_operations ops = {
  .init = op_init,
  .getattr = op_getattr,
  .readdir = op_readdir,
  .open = op_open,
  .read = op_read,
  .release = op_release,
  .statfs = op_statfs,
};

// ---------- Montage ----------

static struct fuse *fuse_handle = NULL;
static pthread_t loop_thread;
static int mounted = 0;

static void *loop_main(void *arg) {
  (void)arg;
  // API 3.1 (libfuse 3.10 d'Ubuntu 22.04 compris) : fils créés à la demande, sans clone_fd.
  fuse_loop_mt(fuse_handle, 0);
  return NULL;
}

static napi_value throw_err(napi_env env, const char *msg) {
  napi_throw_error(env, NULL, msg);
  return NULL;
}

static char *get_string(napi_env env, napi_value v) {
  size_t len = 0;
  if (napi_get_value_string_utf8(env, v, NULL, 0, &len) != napi_ok) return NULL;
  char *s = malloc(len + 1);
  napi_get_value_string_utf8(env, v, s, len + 1, &len);
  return s;
}

static napi_value get_prop(napi_env env, napi_value obj, const char *key) {
  napi_value v = NULL;
  napi_get_named_property(env, obj, key, &v);
  return v;
}

// mount(mountPoint, fsName, hydrate(slot, id)) : monte en lecture seule et sert l'arbre courant.
static napi_value js_mount(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 3) return throw_err(env, "mount(mountPoint, fsName, hydrate)");
  if (mounted) return throw_err(env, "already-mounted");
  char *mp = get_string(env, argv[0]);
  char *fsname = get_string(env, argv[1]);
  if (!mp || !fsname) { free(mp); free(fsname); return throw_err(env, "invalid-arguments"); }

  napi_value name;
  napi_create_string_utf8(env, "lasco-drive-hydrate", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, argv[2], NULL, name, 0, 1, NULL, NULL, NULL, call_hydrate, &hydrate_tsfn) != napi_ok) {
    free(mp); free(fsname);
    return throw_err(env, "tsfn");
  }
  // L'arbre ne doit pas garder Node (et Electron) vivants : la boucle FUSE ne bloque pas la sortie.
  napi_unref_threadsafe_function(env, hydrate_tsfn);

  char fsopt[512];
  snprintf(fsopt, sizeof(fsopt), "-oro,default_permissions,fsname=%s,subtype=lasco", fsname);
  char *args[] = {"lasco-drive", fsopt, NULL};
  struct fuse_args fargs = FUSE_ARGS_INIT(2, args);
  fuse_handle = fuse_new(&fargs, &ops, sizeof(ops), NULL);
  if (!fuse_handle) { free(mp); free(fsname); return throw_err(env, "fuse-new"); }
  if (fuse_mount(fuse_handle, mp) != 0) {
    fuse_destroy(fuse_handle); fuse_handle = NULL;
    free(mp); free(fsname);
    return throw_err(env, "mount-failed");
  }
  free(mp); free(fsname);
  mounted = 1;
  pthread_create(&loop_thread, NULL, loop_main, NULL);
  return NULL;
}

static napi_value js_unmount(napi_env env, napi_callback_info info) {
  (void)info;
  if (!mounted) return NULL;
  fuse_exit(fuse_handle);
  fuse_unmount(fuse_handle);
  pthread_join(loop_thread, NULL);
  fuse_destroy(fuse_handle);
  fuse_handle = NULL;
  mounted = 0;
  // Demandes en attente : échouent.
  pthread_mutex_lock(&req_lock);
  for (int i = 0; i < MAX_REQS; i++) if (reqs[i].used && !reqs[i].done) { reqs[i].done = 1; reqs[i].err = -EIO; pthread_cond_broadcast(&reqs[i].cond); }
  pthread_mutex_unlock(&req_lock);
  if (hydrate_tsfn) { napi_release_threadsafe_function(hydrate_tsfn, napi_tsfn_abort); hydrate_tsfn = NULL; }
  return NULL;
}

// setTree([{ path, id, isDir, size, mtime }]) : remplace l'arbre servi (parents avant enfants).
static napi_value js_set_tree(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  uint32_t len = 0;
  if (argc < 1 || napi_get_array_length(env, argv[0], &len) != napi_ok) return throw_err(env, "array-expected");
  Tree *t = calloc(1, sizeof(Tree));
  t->nbuckets = len * 2 + 64;
  t->buckets = calloc(t->nbuckets, sizeof(Node *));
  t->root = tree_add(t, "/", "root", 1, -1, 0);
  for (uint32_t i = 0; i < len; i++) {
    napi_value item;
    napi_get_element(env, argv[0], i, &item);
    char *path = get_string(env, get_prop(env, item, "path"));
    char *id = get_string(env, get_prop(env, item, "id"));
    bool is_dir = false; double size = -1, mtime = 0;
    napi_get_value_bool(env, get_prop(env, item, "isDir"), &is_dir);
    napi_get_value_double(env, get_prop(env, item, "size"), &size);
    napi_get_value_double(env, get_prop(env, item, "mtime"), &mtime);
    if (!path || path[0] != '/' || strcmp(path, "/") == 0 || tree_get(t, path)) { free(path); free(id); continue; }
    char *parent_path = strdup(path);
    char *slash = strrchr(parent_path, '/');
    if (slash == parent_path) parent_path[1] = 0; else *slash = 0;
    Node *parent = tree_get(t, parent_path);
    free(parent_path);
    if (parent && parent->is_dir) add_child(parent, tree_add(t, path, id, is_dir, (int64_t)size, (int64_t)(mtime / 1000)));
    free(path); free(id);
  }
  pthread_rwlock_wrlock(&tree_lock);
  Tree *old = tree;
  tree = t;
  pthread_rwlock_unlock(&tree_lock);
  tree_free(old);
  return NULL;
}

// complete(slot, path | null, errno) : réponse de JS à une demande de contenu.
static napi_value js_complete(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  int32_t slot = -1, err = 0;
  napi_get_value_int32(env, argv[0], &slot);
  if (argc > 2) napi_get_value_int32(env, argv[2], &err);
  if (slot < 0 || slot >= MAX_REQS) return throw_err(env, "invalid-slot");
  char *path = NULL;
  napi_valuetype t;
  napi_typeof(env, argv[1], &t);
  if (t == napi_string) path = get_string(env, argv[1]);
  pthread_mutex_lock(&req_lock);
  Req *r = &reqs[slot];
  if (r->used && !r->done) {
    if (path && !err) snprintf(r->path, sizeof(r->path), "%s", path);
    r->err = path && !err ? 0 : -(err > 0 ? err : EIO);
    r->done = 1;
    pthread_cond_broadcast(&r->cond);
  }
  pthread_mutex_unlock(&req_lock);
  free(path);
  return NULL;
}

static napi_value init(napi_env env, napi_value exports) {
  for (int i = 0; i < MAX_REQS; i++) pthread_cond_init(&reqs[i].cond, NULL);
  napi_property_descriptor desc[] = {
    {"mount", NULL, js_mount, NULL, NULL, NULL, napi_enumerable, NULL},
    {"unmount", NULL, js_unmount, NULL, NULL, NULL, napi_enumerable, NULL},
    {"setTree", NULL, js_set_tree, NULL, NULL, NULL, napi_enumerable, NULL},
    {"complete", NULL, js_complete, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
