// Lasco Desktop — module natif du processus principal pour My Drive à la demande (docs/drive-on-demand.md).
// Enregistre / retire le domaine File Provider de l'extension embarquée et le signale.
// N-API (ABI stable) : chargé par Electron quelle que soit sa version de Node.
#import <Foundation/Foundation.h>
#import <FileProvider/FileProvider.h>
#include <node_api.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  napi_deferred deferred;
  napi_threadsafe_function tsfn;
} Pending;

typedef struct {
  int ok;
  char *value; // chaîne résultat (ok) ou message d'erreur
} Outcome;

static void call_js(napi_env env, napi_value js_cb, void *context, void *data) {
  Pending *p = (Pending *)context;
  Outcome *o = (Outcome *)data;
  if (env != NULL) {
    napi_value v;
    if (o->ok) {
      if (o->value) napi_create_string_utf8(env, o->value, NAPI_AUTO_LENGTH, &v);
      else napi_get_undefined(env, &v);
      napi_resolve_deferred(env, p->deferred, v);
    } else {
      napi_value msg;
      napi_create_string_utf8(env, o->value ? o->value : "file-provider-error", NAPI_AUTO_LENGTH, &msg);
      napi_create_error(env, NULL, msg, &v);
      napi_reject_deferred(env, p->deferred, v);
    }
  }
  free(o->value);
  free(o);
  napi_release_threadsafe_function(p->tsfn, napi_tsfn_release);
  free(p);
}

static napi_value make_pending(napi_env env, Pending **out) {
  Pending *p = calloc(1, sizeof(Pending));
  napi_value promise, name;
  napi_create_promise(env, &p->deferred, &promise);
  napi_create_string_utf8(env, "lasco-file-provider", NAPI_AUTO_LENGTH, &name);
  napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, NULL, p, call_js, &p->tsfn);
  *out = p;
  return promise;
}

static void settle(Pending *p, int ok, NSString *value) {
  Outcome *o = calloc(1, sizeof(Outcome));
  o->ok = ok;
  o->value = value ? strdup(value.UTF8String) : NULL;
  napi_call_threadsafe_function(p->tsfn, o, napi_tsfn_blocking);
}

static void settle_error(Pending *p, NSError *error) {
  settle(p, 0, error ? [NSString stringWithFormat:@"%@ (%@ %ld)", error.localizedDescription, error.domain, (long)error.code] : nil);
}

static NSString *string_arg(napi_env env, napi_value value) {
  napi_valuetype t;
  if (napi_typeof(env, value, &t) != napi_ok || t != napi_string) return nil;
  size_t len = 0;
  napi_get_value_string_utf8(env, value, NULL, 0, &len);
  if (len == 0 || len > 512) return nil;
  char *buf = malloc(len + 1);
  napi_get_value_string_utf8(env, value, buf, len + 1, &len);
  NSString *s = [NSString stringWithUTF8String:buf];
  free(buf);
  return s;
}

static NSString *prop(napi_env env, napi_value obj, const char *key) {
  napi_value v;
  if (napi_get_named_property(env, obj, key, &v) != napi_ok) return nil;
  return string_arg(env, v);
}

/// Identifiant fixé par Desktop : lettres, chiffres, `-`, `_`, `.`.
static BOOL valid_id(NSString *s) {
  if (!s || s.length == 0 || s.length > 128 || [s hasPrefix:@"."]) return NO;
  NSCharacterSet *bad = [[NSCharacterSet characterSetWithCharactersInString:
      @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_."] invertedSet];
  return [s rangeOfCharacterFromSet:bad].location == NSNotFound;
}

static napi_value throw_type(napi_env env, const char *msg) {
  napi_throw_type_error(env, NULL, msg);
  return NULL;
}

// addDomain({ id, displayName }) → Promise<void>
static napi_value add_domain(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1) return throw_type(env, "options attendues");
  NSString *ident = prop(env, argv[0], "id");
  NSString *display = prop(env, argv[0], "displayName");
  if (!valid_id(ident) || !display) return throw_type(env, "id ou displayName invalide");
  Pending *p; napi_value promise = make_pending(env, &p);
  NSFileProviderDomain *domain = [[NSFileProviderDomain alloc] initWithIdentifier:ident displayName:display];
  [NSFileProviderManager addDomain:domain completionHandler:^(NSError *error) {
    if (error) settle_error(p, error); else settle(p, 1, nil);
  }];
  return promise;
}

static void with_domain(NSString *ident, void (^found)(NSFileProviderDomain *), void (^missing)(NSError *)) {
  [NSFileProviderManager getDomainsWithCompletionHandler:^(NSArray<NSFileProviderDomain *> *domains, NSError *error) {
    if (error) { missing(error); return; }
    for (NSFileProviderDomain *d in domains) {
      if ([d.identifier isEqualToString:ident]) { found(d); return; }
    }
    missing(nil);
  }];
}

// removeDomain(id) → Promise<string|undefined> (dossier des téléchargements gardés, s'il y en a)
static napi_value remove_domain(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  NSString *ident = argc ? string_arg(env, argv[0]) : nil;
  if (!valid_id(ident)) return throw_type(env, "id invalide");
  Pending *p; napi_value promise = make_pending(env, &p);
  with_domain(ident, ^(NSFileProviderDomain *d) {
    [NSFileProviderManager removeDomain:d mode:NSFileProviderDomainRemovalModePreserveDownloadedUserData
                      completionHandler:^(NSURL *preserved, NSError *error) {
      if (error) settle_error(p, error); else settle(p, 1, preserved.path);
    }];
  }, ^(NSError *error) { if (error) settle_error(p, error); else settle(p, 1, nil); });
  return promise;
}

// signal(id) → Promise<void> : l'extension relit My Drive (ensemble de travail).
static napi_value signal_domain(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  NSString *ident = argc ? string_arg(env, argv[0]) : nil;
  if (!valid_id(ident)) return throw_type(env, "id invalide");
  Pending *p; napi_value promise = make_pending(env, &p);
  with_domain(ident, ^(NSFileProviderDomain *d) {
    NSFileProviderManager *m = [NSFileProviderManager managerForDomain:d];
    [m signalEnumeratorForContainerItemIdentifier:NSFileProviderWorkingSetContainerItemIdentifier
                                completionHandler:^(NSError *error) {
      if (error) settle_error(p, error); else settle(p, 1, nil);
    }];
  }, ^(NSError *error) { settle(p, 0, error ? error.localizedDescription : @"domain-not-found"); });
  return promise;
}

// rootPath(id) → Promise<string> : dossier affiché dans le Finder.
static napi_value root_path(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  NSString *ident = argc ? string_arg(env, argv[0]) : nil;
  if (!valid_id(ident)) return throw_type(env, "id invalide");
  Pending *p; napi_value promise = make_pending(env, &p);
  with_domain(ident, ^(NSFileProviderDomain *d) {
    NSFileProviderManager *m = [NSFileProviderManager managerForDomain:d];
    [m getUserVisibleURLForItemIdentifier:NSFileProviderRootContainerItemIdentifier
                        completionHandler:^(NSURL *url, NSError *error) {
      if (error || !url) settle_error(p, error); else settle(p, 1, url.path);
    }];
  }, ^(NSError *error) { settle(p, 0, error ? error.localizedDescription : @"domain-not-found"); });
  return promise;
}

// itemPath(domainId, itemId) → Promise<string> : chemin affiché dans le Finder d'un élément
// (`folder:<id>`, `file:<refId>`, ou `root`). Échoue si l'élément n'est pas (encore) dans l'emplacement.
static napi_value item_path(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  NSString *ident = argc > 0 ? string_arg(env, argv[0]) : nil;
  NSString *item = argc > 1 ? string_arg(env, argv[1]) : nil;
  if (!valid_id(ident) || !item) return throw_type(env, "id invalide");
  NSFileProviderItemIdentifier target;
  if ([item isEqualToString:@"root"]) {
    target = NSFileProviderRootContainerItemIdentifier;
  } else {
    NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"^(folder|file):[A-Za-z0-9_-]{1,64}$" options:0 error:nil];
    if ([re numberOfMatchesInString:item options:0 range:NSMakeRange(0, item.length)] != 1) return throw_type(env, "élément invalide");
    target = item;
  }
  Pending *p; napi_value promise = make_pending(env, &p);
  with_domain(ident, ^(NSFileProviderDomain *d) {
    NSFileProviderManager *m = [NSFileProviderManager managerForDomain:d];
    [m getUserVisibleURLForItemIdentifier:target completionHandler:^(NSURL *url, NSError *error) {
      if (error || !url) settle_error(p, error); else settle(p, 1, url.path);
    }];
  }, ^(NSError *error) { settle(p, 0, error ? error.localizedDescription : @"domain-not-found"); });
  return promise;
}

// listDomains() → Promise<string> (identifiants séparés par des retours à la ligne)
static napi_value list_domains(napi_env env, napi_callback_info info) {
  Pending *p; napi_value promise = make_pending(env, &p);
  [NSFileProviderManager getDomainsWithCompletionHandler:^(NSArray<NSFileProviderDomain *> *domains, NSError *error) {
    if (error) { settle_error(p, error); return; }
    NSMutableArray *ids = [NSMutableArray array];
    for (NSFileProviderDomain *d in domains) [ids addObject:d.identifier];
    settle(p, 1, [ids componentsJoinedByString:@"\n"]);
  }];
  return promise;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
    {"addDomain", NULL, add_domain, NULL, NULL, NULL, napi_enumerable, NULL},
    {"removeDomain", NULL, remove_domain, NULL, NULL, NULL, napi_enumerable, NULL},
    {"signal", NULL, signal_domain, NULL, NULL, NULL, napi_enumerable, NULL},
    {"rootPath", NULL, root_path, NULL, NULL, NULL, napi_enumerable, NULL},
    {"itemPath", NULL, item_path, NULL, NULL, NULL, napi_enumerable, NULL},
    {"listDomains", NULL, list_domains, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
