// Lasco Desktop — My Drive à la demande sous Windows (docs/drive-on-demand.md).
// Racine de synchronisation Cloud Files (cfapi, celle de OneDrive) : fichiers fantômes avec leur
// vrai nom et leur taille ; ouvrir un fichier déclenche FETCH_DATA, relayé au processus principal
// qui télécharge le contenu dans un cache puis appelle transfer(). « Toujours garder sur cet
// appareil » et « Libérer de l'espace » sont gérés par l'Explorateur.
// N-API (ABI stable) : chargé par Electron quelle que soit sa version de Node.
#define WIN32_NO_STATUS
#include <windows.h>
#include <cstddef>
#undef WIN32_NO_STATUS
#include <ntstatus.h>
#include <cfapi.h>
#include <node_api.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#pragma comment(lib, "cldapi.lib")

namespace {

// ---------- Utilitaires ----------

std::wstring Utf8ToWide(const std::string& s) {
  if (s.empty()) return std::wstring();
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring w(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
  return w;
}

std::string HrMessage(const char* what, HRESULT hr) {
  char buf[128];
  snprintf(buf, sizeof(buf), "%s (0x%08lx)", what, (unsigned long)hr);
  return buf;
}

napi_value Throw(napi_env env, const std::string& msg) {
  napi_throw_error(env, nullptr, msg.c_str());
  return nullptr;
}

bool GetString(napi_env env, napi_value v, std::string* out) {
  size_t len = 0;
  if (napi_get_value_string_utf8(env, v, nullptr, 0, &len) != napi_ok) return false;
  out->resize(len);
  return napi_get_value_string_utf8(env, v, &(*out)[0], len + 1, &len) == napi_ok;
}

napi_value Prop(napi_env env, napi_value obj, const char* key) {
  napi_value v = nullptr;
  napi_get_named_property(env, obj, key, &v);
  return v;
}

bool PropString(napi_env env, napi_value obj, const char* key, std::string* out) {
  napi_value v = Prop(env, obj, key);
  napi_valuetype t;
  if (!v || napi_typeof(env, v, &t) != napi_ok || t != napi_string) return false;
  return GetString(env, v, out);
}

double PropNumber(napi_env env, napi_value obj, const char* key, double fallback) {
  napi_value v = Prop(env, obj, key);
  double d = fallback;
  if (v) napi_get_value_double(env, v, &d);
  return d;
}

bool PropBool(napi_env env, napi_value obj, const char* key) {
  napi_value v = Prop(env, obj, key);
  bool b = false;
  if (v) napi_get_value_bool(env, v, &b);
  return b;
}

/// Millisecondes depuis 1970 → FILETIME (100 ns depuis 1601).
LARGE_INTEGER ToFileTime(double ms) {
  LARGE_INTEGER li;
  li.QuadPart = (LONGLONG)(ms * 10000.0) + 116444736000000000LL;
  return li;
}

// ---------- Connexion et demandes de contenu ----------

struct Fetch {
  CF_CONNECTION_KEY connection;
  CF_TRANSFER_KEY transfer;
  CF_REQUEST_KEY request;
  LONGLONG offset;
  LONGLONG length;
  std::atomic<bool> cancelled{false};
};

std::mutex g_lock;
std::map<int64_t, Fetch*> g_fetches;
std::atomic<int64_t> g_nextId{1};
napi_threadsafe_function g_onFetch = nullptr;
CF_CONNECTION_KEY g_connection{};
bool g_connected = false;

struct FetchCall {
  int64_t id;
  std::string identity;
  LONGLONG offset;
  LONGLONG length;
};

void CallOnFetch(napi_env env, napi_value js_cb, void*, void* data) {
  FetchCall* c = static_cast<FetchCall*>(data);
  if (env && js_cb) {
    napi_value args[4], undef;
    napi_create_int64(env, c->id, &args[0]);
    napi_create_string_utf8(env, c->identity.c_str(), c->identity.size(), &args[1]);
    napi_create_double(env, (double)c->offset, &args[2]);
    napi_create_double(env, (double)c->length, &args[3]);
    napi_get_undefined(env, &undef);
    napi_call_function(env, undef, js_cb, 4, args, nullptr);
  }
  delete c;
}

void TransferStatus(const Fetch& f, NTSTATUS status, const void* buffer, LONGLONG offset, LONGLONG length) {
  CF_OPERATION_INFO info{};
  info.StructSize = sizeof(info);
  info.Type = CF_OPERATION_TYPE_TRANSFER_DATA;
  info.ConnectionKey = f.connection;
  info.TransferKey = f.transfer;
  info.RequestKey = f.request;
  CF_OPERATION_PARAMETERS params{};
  // CF_SIZE_OF_OP_PARAM n'est pas défini par tous les SDK : même calcul (début du champ + sa taille).
  params.ParamSize = static_cast<ULONG>(offsetof(CF_OPERATION_PARAMETERS, TransferData) + sizeof(params.TransferData));
  params.TransferData.CompletionStatus = status;
  params.TransferData.Buffer = buffer;
  params.TransferData.Offset.QuadPart = offset;
  params.TransferData.Length.QuadPart = length;
  CfExecute(&info, &params);
}

void CALLBACK OnFetchData(const CF_CALLBACK_INFO* info, const CF_CALLBACK_PARAMETERS* params) {
  auto* f = new Fetch();
  f->connection = info->ConnectionKey;
  f->transfer = info->TransferKey;
  f->request = info->RequestKey;
  f->offset = params->FetchData.RequiredFileOffset.QuadPart;
  f->length = params->FetchData.RequiredLength.QuadPart;
  std::string identity;
  if (info->FileIdentity && info->FileIdentityLength > 0 && info->FileIdentityLength < 4096) {
    identity.assign(static_cast<const char*>(info->FileIdentity), info->FileIdentityLength);
  }
  int64_t id = g_nextId++;
  {
    std::lock_guard<std::mutex> lock(g_lock);
    g_fetches[id] = f;
  }
  auto* call = new FetchCall{id, identity, f->offset, f->length};
  if (!g_onFetch || napi_call_threadsafe_function(g_onFetch, call, napi_tsfn_nonblocking) != napi_ok) {
    delete call;
    {
      std::lock_guard<std::mutex> lock(g_lock);
      g_fetches.erase(id);
    }
    TransferStatus(*f, STATUS_CLOUD_FILE_UNSUCCESSFUL, nullptr, f->offset, f->length);
    delete f;
  }
}

void CALLBACK OnCancelFetch(const CF_CALLBACK_INFO* info, const CF_CALLBACK_PARAMETERS*) {
  std::lock_guard<std::mutex> lock(g_lock);
  for (auto& kv : g_fetches) {
    if (kv.second->transfer.QuadPart == info->TransferKey.QuadPart) kv.second->cancelled = true;
  }
}

Fetch* TakeFetch(int64_t id) {
  std::lock_guard<std::mutex> lock(g_lock);
  auto it = g_fetches.find(id);
  if (it == g_fetches.end()) return nullptr;
  Fetch* f = it->second;
  g_fetches.erase(it);
  return f;
}

/// Envoie tout le fichier du cache (morceaux de 4 Mo, multiples de 4 Ko sauf le dernier).
void TransferFile(Fetch* f, std::wstring path) {
  HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                         FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
  if (h == INVALID_HANDLE_VALUE) {
    TransferStatus(*f, STATUS_CLOUD_FILE_UNSUCCESSFUL, nullptr, f->offset, f->length);
    delete f;
    return;
  }
  LARGE_INTEGER size{};
  GetFileSizeEx(h, &size);
  const DWORD chunk = 4 * 1024 * 1024;
  std::vector<char> buf(chunk);
  LONGLONG offset = 0;
  bool ok = true;
  while (offset < size.QuadPart) {
    if (f->cancelled) { ok = false; break; }
    DWORD want = (DWORD)std::min<LONGLONG>((LONGLONG)chunk, size.QuadPart - offset);
    DWORD got = 0;
    if (!ReadFile(h, buf.data(), want, &got, nullptr) || got != want) { ok = false; break; }
    TransferStatus(*f, STATUS_SUCCESS, buf.data(), offset, got);
    offset += got;
  }
  CloseHandle(h);
  if (!ok && !f->cancelled) TransferStatus(*f, STATUS_CLOUD_FILE_UNSUCCESSFUL, nullptr, offset, f->length);
  delete f;
}

// ---------- API JS ----------

// register({ rootPath, id, displayName, version }) : déclare la racine (CfRegisterSyncRoot, mise à jour si déjà là).
napi_value Register(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string root, id, name, version;
  if (argc < 1 || !PropString(env, argv[0], "rootPath", &root) || !PropString(env, argv[0], "id", &id) ||
      !PropString(env, argv[0], "displayName", &name) || !PropString(env, argv[0], "version", &version)) {
    return Throw(env, "register({ rootPath, id, displayName, version })");
  }
  std::wstring wroot = Utf8ToWide(root), wname = Utf8ToWide(name), wversion = Utf8ToWide(version);
  CF_SYNC_REGISTRATION reg{};
  reg.StructSize = sizeof(reg);
  reg.ProviderName = wname.c_str();
  reg.ProviderVersion = wversion.c_str();
  reg.SyncRootIdentity = id.data();
  reg.SyncRootIdentityLength = (DWORD)id.size();
  // {9E0A8D2B-6C3E-4F57-9B7A-1C5D4A3E2F10} : fournisseur Lasco.
  reg.ProviderId = {0x9e0a8d2b, 0x6c3e, 0x4f57, {0x9b, 0x7a, 0x1c, 0x5d, 0x4a, 0x3e, 0x2f, 0x10}};
  CF_SYNC_POLICIES policies{};
  policies.StructSize = sizeof(policies);
  policies.Hydration.Primary = CF_HYDRATION_POLICY_PROGRESSIVE;
  policies.Hydration.Modifier = CF_HYDRATION_POLICY_MODIFIER_NONE;
  policies.Population.Primary = CF_POPULATION_POLICY_ALWAYS_FULL;
  policies.Population.Modifier = CF_POPULATION_POLICY_MODIFIER_NONE;
  policies.InSync = CF_INSYNC_POLICY_TRACK_ALL;
  policies.HardLink = CF_HARDLINK_POLICY_NONE;
  HRESULT hr = CfRegisterSyncRoot(wroot.c_str(), &reg, &policies, CF_REGISTER_FLAG_UPDATE);
  if (FAILED(hr)) return Throw(env, HrMessage("register-failed", hr));
  return nullptr;
}

// connect(rootPath, onFetch(id, identity, offset, length)) : reçoit les demandes de contenu.
napi_value Connect(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string root;
  if (argc < 2 || !GetString(env, argv[0], &root)) return Throw(env, "connect(rootPath, onFetch)");
  if (g_connected) return Throw(env, "already-connected");
  napi_value name;
  napi_create_string_utf8(env, "lasco-cloud-files-fetch", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, argv[1], nullptr, name, 0, 1, nullptr, nullptr, nullptr, CallOnFetch, &g_onFetch) != napi_ok) {
    return Throw(env, "tsfn");
  }
  napi_unref_threadsafe_function(env, g_onFetch);
  static CF_CALLBACK_REGISTRATION table[] = {
    {CF_CALLBACK_TYPE_FETCH_DATA, OnFetchData},
    {CF_CALLBACK_TYPE_CANCEL_FETCH_DATA, OnCancelFetch},
    CF_CALLBACK_REGISTRATION_END,
  };
  std::wstring wroot = Utf8ToWide(root);
  HRESULT hr = CfConnectSyncRoot(wroot.c_str(), table, nullptr, CF_CONNECT_FLAG_NONE, &g_connection);
  if (FAILED(hr)) {
    napi_release_threadsafe_function(g_onFetch, napi_tsfn_abort);
    g_onFetch = nullptr;
    return Throw(env, HrMessage("connect-failed", hr));
  }
  g_connected = true;
  return nullptr;
}

// disconnect() : plus de demandes ; celles en cours échouent.
napi_value Disconnect(napi_env env, napi_callback_info) {
  if (g_connected) {
    CfDisconnectSyncRoot(g_connection);
    g_connected = false;
  }
  std::vector<Fetch*> pending;
  {
    std::lock_guard<std::mutex> lock(g_lock);
    for (auto& kv : g_fetches) pending.push_back(kv.second);
    g_fetches.clear();
  }
  for (Fetch* f : pending) delete f;
  if (g_onFetch) {
    napi_release_threadsafe_function(g_onFetch, napi_tsfn_abort);
    g_onFetch = nullptr;
  }
  return nullptr;
}

// unregister(rootPath) : retire la racine (les fichiers restent sur le disque).
napi_value Unregister(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string root;
  if (argc < 1 || !GetString(env, argv[0], &root)) return Throw(env, "unregister(rootPath)");
  HRESULT hr = CfUnregisterSyncRoot(Utf8ToWide(root).c_str());
  if (FAILED(hr)) return Throw(env, HrMessage("unregister-failed", hr));
  return nullptr;
}

// transfer(id, cachePath) : contenu prêt, envoyé à Windows (sur un autre fil).
napi_value Transfer(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int64_t id = 0;
  std::string path;
  if (argc < 2 || napi_get_value_int64(env, argv[0], &id) != napi_ok || !GetString(env, argv[1], &path)) {
    return Throw(env, "transfer(id, path)");
  }
  Fetch* f = TakeFetch(id);
  if (!f) return nullptr;
  std::thread(TransferFile, f, Utf8ToWide(path)).detach();
  return nullptr;
}

// fail(id) : contenu indisponible (réseau, session) ; l'Explorateur affiche l'erreur.
napi_value Fail(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int64_t id = 0;
  if (argc < 1 || napi_get_value_int64(env, argv[0], &id) != napi_ok) return Throw(env, "fail(id)");
  Fetch* f = TakeFetch(id);
  if (!f) return nullptr;
  TransferStatus(*f, STATUS_CLOUD_FILE_UNSUCCESSFUL, nullptr, f->offset, f->length);
  delete f;
  return nullptr;
}

// createPlaceholders(dirPath, [{ name, identity, isDir, size, mtime }]) → [codes HRESULT]
napi_value CreatePlaceholders(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string dir;
  uint32_t len = 0;
  if (argc < 2 || !GetString(env, argv[0], &dir) || napi_get_array_length(env, argv[1], &len) != napi_ok) {
    return Throw(env, "createPlaceholders(dirPath, items)");
  }
  std::vector<std::wstring> names(len);
  std::vector<std::string> identities(len);
  std::vector<CF_PLACEHOLDER_CREATE_INFO> infos(len);
  for (uint32_t i = 0; i < len; i++) {
    napi_value item;
    napi_get_element(env, argv[1], i, &item);
    std::string name;
    PropString(env, item, "name", &name);
    PropString(env, item, "identity", &identities[i]);
    names[i] = Utf8ToWide(name);
    bool isDir = PropBool(env, item, "isDir");
    double size = PropNumber(env, item, "size", 0);
    double mtime = PropNumber(env, item, "mtime", 0);
    if (mtime <= 0) {
      FILETIME now;
      GetSystemTimeAsFileTime(&now);
      mtime = ((double)(((ULONGLONG)now.dwHighDateTime << 32) | now.dwLowDateTime) - 116444736000000000.0) / 10000.0;
    }
    CF_PLACEHOLDER_CREATE_INFO& p = infos[i];
    p.RelativeFileName = names[i].c_str();
    p.FileIdentity = identities[i].data();
    p.FileIdentityLength = (DWORD)identities[i].size();
    LARGE_INTEGER ft = ToFileTime(mtime);
    p.FsMetadata.BasicInfo.CreationTime = ft;
    p.FsMetadata.BasicInfo.LastWriteTime = ft;
    p.FsMetadata.BasicInfo.LastAccessTime = ft;
    p.FsMetadata.BasicInfo.ChangeTime = ft;
    // Lecture seule en v1 : les fichiers ne se modifient que dans Lasco.
    p.FsMetadata.BasicInfo.FileAttributes = isDir ? FILE_ATTRIBUTE_DIRECTORY : (FILE_ATTRIBUTE_NORMAL | FILE_ATTRIBUTE_READONLY);
    p.FsMetadata.FileSize.QuadPart = isDir ? 0 : (LONGLONG)size;
    p.Flags = CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC |
              (isDir ? CF_PLACEHOLDER_CREATE_FLAG_DISABLE_ON_DEMAND_POPULATION : CF_PLACEHOLDER_CREATE_FLAG_NONE);
  }
  DWORD processed = 0;
  if (len > 0) CfCreatePlaceholders(Utf8ToWide(dir).c_str(), infos.data(), len, CF_CREATE_FLAG_NONE, &processed);
  napi_value results;
  napi_create_array_with_length(env, len, &results);
  for (uint32_t i = 0; i < len; i++) {
    napi_value code;
    napi_create_int64(env, (int64_t)infos[i].Result, &code);
    napi_set_element(env, results, i, code);
  }
  return results;
}

// updatePlaceholder(path, { identity, size, mtime }) : nouvelle version, contenu local libéré.
napi_value UpdatePlaceholder(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string path, identity;
  if (argc < 2 || !GetString(env, argv[0], &path) || !PropString(env, argv[1], "identity", &identity)) {
    return Throw(env, "updatePlaceholder(path, { identity, size, mtime })");
  }
  double size = PropNumber(env, argv[1], "size", 0);
  double mtime = PropNumber(env, argv[1], "mtime", 0);
  HANDLE protectedHandle = INVALID_HANDLE_VALUE;
  HRESULT hr = CfOpenFileWithOplock(Utf8ToWide(path).c_str(), CF_OPEN_FILE_FLAG_EXCLUSIVE, &protectedHandle);
  if (FAILED(hr)) return Throw(env, HrMessage("open-failed", hr));
  CF_FS_METADATA meta{};
  LARGE_INTEGER ft = ToFileTime(mtime > 0 ? mtime : 0);
  if (mtime > 0) {
    meta.BasicInfo.LastWriteTime = ft;
    meta.BasicInfo.ChangeTime = ft;
  }
  meta.BasicInfo.FileAttributes = FILE_ATTRIBUTE_NORMAL | FILE_ATTRIBUTE_READONLY;
  meta.FileSize.QuadPart = (LONGLONG)size;
  hr = CfUpdatePlaceholder(CfGetWin32HandleFromProtectedHandle(protectedHandle), &meta, identity.data(), (DWORD)identity.size(),
                           nullptr, 0, CF_UPDATE_FLAG_DEHYDRATE | CF_UPDATE_FLAG_MARK_IN_SYNC, nullptr, nullptr);
  CfCloseHandle(protectedHandle);
  if (FAILED(hr)) return Throw(env, HrMessage("update-failed", hr));
  return nullptr;
}

// revert(path) : redevient un fichier ordinaire (retrait de l'emplacement, contenu gardé).
napi_value Revert(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string path;
  if (argc < 1 || !GetString(env, argv[0], &path)) return Throw(env, "revert(path)");
  HANDLE protectedHandle = INVALID_HANDLE_VALUE;
  HRESULT hr = CfOpenFileWithOplock(Utf8ToWide(path).c_str(), CF_OPEN_FILE_FLAG_EXCLUSIVE, &protectedHandle);
  if (FAILED(hr)) return Throw(env, HrMessage("open-failed", hr));
  hr = CfRevertPlaceholder(CfGetWin32HandleFromProtectedHandle(protectedHandle), CF_REVERT_FLAG_NONE, nullptr);
  CfCloseHandle(protectedHandle);
  if (FAILED(hr)) return Throw(env, HrMessage("revert-failed", hr));
  return nullptr;
}

// isHydrated(path) : le contenu est-il sur le disque (pas seulement le fantôme) ?
napi_value IsHydrated(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string path;
  if (argc < 1 || !GetString(env, argv[0], &path)) return Throw(env, "isHydrated(path)");
  DWORD attrs = GetFileAttributesW(Utf8ToWide(path).c_str());
  bool hydrated = attrs != INVALID_FILE_ATTRIBUTES &&
                  !(attrs & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_OFFLINE));
  napi_value result;
  napi_get_boolean(env, hydrated, &result);
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
    {"register", nullptr, Register, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"unregister", nullptr, Unregister, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"connect", nullptr, Connect, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"disconnect", nullptr, Disconnect, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"transfer", nullptr, Transfer, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"fail", nullptr, Fail, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"createPlaceholders", nullptr, CreatePlaceholders, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"updatePlaceholder", nullptr, UpdatePlaceholder, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"revert", nullptr, Revert, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"isHydrated", nullptr, IsHydrated, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
