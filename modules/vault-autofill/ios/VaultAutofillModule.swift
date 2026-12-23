import ExpoModulesCore
import AuthenticationServices
import CommonCrypto
import CryptoKit
import Foundation
import NetworkExtension
import UIKit
import UniformTypeIdentifiers
import UserNotifications

// iOS side of the vault-autofill module. Mirrors the Android module's JS API.
//
// Logins are mirrored into a keychain access group shared with the AutoFill
// extension (targets/autofill). The group is per variant
// ("<team>.<bundle id>.shared", plugins/withIosAutofill.js) and is never the app's
// default group, so expo-secure-store items stay out of the extension's reach.
// Each login is two items, so the extension can list logins without reading any
// password:
//   indexService       {id, label, username, websites, apps}  (apps = appCerts keys)
//   credentialService  {id, password, totp?}
// Everything that touches the shared group or ASCredentialIdentityStore is a no-op
// unless the app was built with IOS_AUTOFILL=1 (Info.plist key
// SecretVaultAutofillEnabled). copySensitive and deriveKeyPbkdf2 always work.
//
// "options" in metaService holds {copyTotpAfterFill, enabled}; the extension
// offers nothing unless enabled is true.
// Pending saves: iOS has no save-password callback for credential providers, so
// getPendingSaves always returns [].
// Usage events: the extension adds one usageService item per fill (random
// account); consumeUsageEvents returns and deletes them one by one, so a fill
// recorded meanwhile is never lost.

private let credentialService = "secret-vault-autofill"
private let indexService = "secret-vault-autofill-index"
private let passkeyIndexService = "secret-vault-autofill-passkey-index"
private let passkeySecretService = "secret-vault-autofill-passkey-secret"
private let metaService = "secret-vault-autofill-meta"
private let usageService = "secret-vault-autofill-usage"
private let identitiesStaleKey = "SecretVaultAutofillIdentitiesStale"
private let autoBackupBookmarkKey = "SecretVaultAutoBackupBookmark"
private let autoBackupLabelKey = "SecretVaultAutoBackupLabel"
private let backupBookmarkUri = "ios-bookmark://auto-backup"

// Expiry reminders: one fixed, value-free text. Only the trigger times differ.
private let reminderText = "Something in your vault expires soon. Open Secret Vault to see what."
private let reminderIds = (0..<20).map { "secret-vault-reminder-\($0)" }

// Websites and apps share one list ("github.com", "com.instagram.android").
// Port of isAppPackage in src/components/entry/sites.ts: keep both sets identical
// to that file (and to targets/autofill/CredentialProviderViewController.swift).
private let reverseDnsPrefixes: Set<String> = [
  "com", "org", "net", "io", "me", "co", "de", "uk", "fr", "in", "edu", "gov", "info", "us",
  "ca", "au", "jp", "ch", "nl", "se", "ru", "br", "it", "es", "kr", "cn", "tw", "nz", "be",
  "at", "dk", "no", "fi", "pl", "cz", "il", "za", "mx", "ar", "tv", "ai",
]

private let commonTlds: Set<String> = [
  "com", "org", "net", "io", "me", "co", "dev", "app", "ai", "gov", "edu", "info", "uk", "de",
  "in", "us", "ca", "au", "fr", "jp",
]

private func isAppPackage(_ site: String) -> Bool {
  let parts = site.lowercased().split(separator: ".", omittingEmptySubsequences: false).map(String.init)
  guard parts.count >= 2, reverseDnsPrefixes.contains(parts[0]) else { return false }
  // "me.com", "in.gov": two segments ending in a TLD are domains.
  if parts.count == 2 && commonTlds.contains(parts[1]) { return false }
  return true
}

private func normalizeKey(_ raw: String) -> String {
  raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
}

private func normalizeHost(_ raw: String) -> String {
  var h = normalizeKey(raw)
  // Same rule as Kotlin CredentialMatcher.normalizeHost and JS normalizeWebsites:
  // "[::1]:8080" -> "[::1]"; "host:port" -> "host"; a bare IPv6 literal (2+ colons) is left alone.
  if h.hasPrefix("[") {
    if let close = h.firstIndex(of: "]") { h = String(h[...close]) }
  } else if h.filter({ $0 == ":" }).count == 1 {
    h = String(h.prefix(while: { $0 != ":" }))
  }
  if h.hasPrefix("www.") { h = String(h.dropFirst(4)) }
  while h.hasSuffix(".") { h = String(h.dropLast()) }
  return h
}

/// The web domains a login may be offered on: its websites minus app ids. A key of
/// the entry's appCerts is always an app, whatever it looks like.
private func webDomains(websites: [String], apps: [String]) -> [String] {
  let appKeys = Set(apps.map(normalizeKey))
  var out: [String] = []
  for site in websites {
    let key = normalizeKey(site)
    if key.isEmpty || appKeys.contains(key) || isAppPackage(key) { continue }
    let host = normalizeHost(site)
    if host.contains("."), !out.contains(host) { out.append(host) }
  }
  return out
}

private func vaultError(_ message: String, code: Int = 0) -> NSError {
  NSError(domain: "VaultAutofill", code: code, userInfo: [NSLocalizedDescriptionKey: message])
}

private func base64UrlEncode(_ data: Data) -> String {
  data.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

private func base64UrlDecode(_ raw: String) -> Data? {
  var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    .replacingOccurrences(of: "-", with: "+")
    .replacingOccurrences(of: "_", with: "/")
  while s.hasSuffix("=") { s.removeLast() }
  let rem = s.count % 4
  if rem == 1 { return nil }
  if rem == 2 { s += "==" }
  else if rem == 3 { s += "=" }
  return Data(base64Encoded: s)
}

private func keychainError(_ operation: String, _ status: OSStatus) -> NSError {
  let detail = (SecCopyErrorMessageString(status, nil) as String?) ?? "OSStatus \(status)"
  return vaultError("Keychain \(operation) failed: \(detail)", code: Int(status))
}

/// Non-secret metadata of one mirrored login (indexService).
private struct LoginMeta {
  let id: String
  let label: String
  let username: String
  let websites: [String]
  let apps: [String]

  init(id: String, label: String, username: String, websites: [String], apps: [String]) {
    self.id = id
    self.label = label
    self.username = username
    self.websites = websites
    self.apps = apps
  }

  init?(data: Data) {
    guard let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = d["id"] as? String, !id.isEmpty else { return nil }
    self.init(
      id: id,
      label: d["label"] as? String ?? "",
      username: d["username"] as? String ?? "",
      websites: (d["websites"] as? [Any])?.compactMap { $0 as? String } ?? [],
      apps: (d["apps"] as? [Any])?.compactMap { $0 as? String } ?? []
    )
  }

  func json() -> Data? {
    try? JSONSerialization.data(withJSONObject: [
      "id": id, "label": label, "username": username, "websites": websites, "apps": apps,
    ])
  }
}

/// Non-secret metadata of one stored passkey (passkeyIndexService).
private struct PasskeyMeta {
  let id: String
  let rpId: String
  let rpName: String?
  let userName: String
  let userDisplayName: String?
  let userHandle: String
  let credentialId: String
  let createdAt: Int64
  var lastUsedAt: Int64?
  let origin: String?
  let appPackage: String?
  let appCertSha256: String?
  var synced: Bool

  init(
    id: String,
    rpId: String,
    rpName: String?,
    userName: String,
    userDisplayName: String?,
    userHandle: String,
    credentialId: String,
    createdAt: Int64,
    lastUsedAt: Int64?,
    origin: String?,
    appPackage: String?,
    appCertSha256: String?,
    synced: Bool
  ) {
    self.id = id
    self.rpId = rpId
    self.rpName = rpName
    self.userName = userName
    self.userDisplayName = userDisplayName
    self.userHandle = userHandle
    self.credentialId = credentialId
    self.createdAt = createdAt
    self.lastUsedAt = lastUsedAt
    self.origin = origin
    self.appPackage = appPackage
    self.appCertSha256 = appCertSha256
    self.synced = synced
  }

  init?(data: Data) {
    guard let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = d["id"] as? String, !id.isEmpty,
          let rpId = d["rpId"] as? String, !rpId.isEmpty,
          let userHandle = d["userHandle"] as? String, !userHandle.isEmpty,
          let credentialId = d["credentialId"] as? String, !credentialId.isEmpty else { return nil }
    func optStr(_ k: String) -> String? {
      guard let s = d[k] as? String, !s.isEmpty else { return nil }
      return s
    }
    self.init(
      id: id,
      rpId: rpId,
      rpName: optStr("rpName"),
      userName: d["userName"] as? String ?? "",
      userDisplayName: optStr("userDisplayName"),
      userHandle: userHandle,
      credentialId: credentialId,
      createdAt: (d["createdAt"] as? NSNumber)?.int64Value ?? 0,
      lastUsedAt: (d["lastUsedAt"] as? NSNumber)?.int64Value,
      origin: optStr("origin"),
      appPackage: optStr("appPackage"),
      appCertSha256: optStr("appCertSha256"),
      synced: (d["synced"] as? Bool) ?? true
    )
  }

  func json() -> Data? {
    var d: [String: Any] = [
      "id": id,
      "rpId": rpId,
      "userName": userName,
      "userHandle": userHandle,
      "credentialId": credentialId,
      "createdAt": createdAt,
      "synced": synced,
    ]
    if let rpName = rpName { d["rpName"] = rpName }
    if let userDisplayName = userDisplayName { d["userDisplayName"] = userDisplayName }
    if let lastUsedAt = lastUsedAt { d["lastUsedAt"] = lastUsedAt }
    if let origin = origin { d["origin"] = origin }
    if let appPackage = appPackage { d["appPackage"] = appPackage }
    if let appCertSha256 = appCertSha256 { d["appCertSha256"] = appCertSha256 }
    return try? JSONSerialization.data(withJSONObject: d)
  }
}

private final class BackupFolderPickerDelegate: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private let onComplete: (URL?) -> Void
  private var settled = false

  init(onComplete: @escaping (URL?) -> Void) {
    self.onComplete = onComplete
  }

  private func finish(_ url: URL?) {
    guard !settled else { return }
    settled = true
    onComplete(url)
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    finish(urls.first)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(nil)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish(nil)
  }
}

public class VaultAutofillModule: Module {
  private var clearTimer: Timer?
  private var lastCopyChangeCount: Int?
  private var folderPickerDelegate: BackupFolderPickerDelegate?
  private var folderPickerPromise: Promise?
  private var buildEnabled: Bool {
    (Bundle.main.object(forInfoDictionaryKey: "SecretVaultAutofillEnabled") as? Bool) == true
      && accessGroup != nil
  }

  private var accessGroup: String? {
    let group = Bundle.main.object(forInfoDictionaryKey: "SecretVaultKeychainGroup") as? String
    // An unsigned build has no team, so the prefix is empty or unresolved and the entitlement
    // doesn't exist: every keychain call would fail. A real group starts with the 10-character team id.
    guard let group = group,
          group.range(of: "^[A-Z0-9]{10}\\.", options: .regularExpression) != nil else { return nil }
    return group
  }

  private var supported: Bool {
    if #available(iOS 17.0, *) { return buildEnabled }
    return false
  }

  private func notificationPermission(_ promise: Promise) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      switch settings.authorizationStatus {
      case .authorized, .provisional, .ephemeral: promise.resolve("granted")
      default: promise.resolve("denied")
      }
    }
  }

  // MARK: Keychain (shared group only; callers check `supported` first)

  private func baseQuery(service: String, account: String?) -> [String: Any] {
    var q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
    ]
    if let account = account { q[kSecAttrAccount as String] = account }
    if let group = accessGroup { q[kSecAttrAccessGroup as String] = group }
    return q
  }

  // Update in place (no window where the item is missing), add when new.
  private func keychainSet(service: String, account: String, data: Data) throws {
    let query = baseQuery(service: service, account: account)
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    ]
    var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      var add = query
      for (key, value) in attributes { add[key] = value }
      status = SecItemAdd(add as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw keychainError("write", status) }
  }

  private func keychainGet(service: String, account: String) -> Data? {
    var q = baseQuery(service: service, account: account)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
    return out as? Data
  }

  private func keychainGetStrict(service: String, account: String) throws -> Data? {
    var q = baseQuery(service: service, account: account)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw keychainError("read", status) }
    return out as? Data
  }

  /// Every item of `service` as (account, data).
  private func keychainAll(service: String) throws -> [(account: String, data: Data)] {
    var q = baseQuery(service: service, account: nil)
    q[kSecReturnData as String] = true
    q[kSecReturnAttributes as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitAll
    var out: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess else { throw keychainError("read", status) }
    let items = out as? [[String: Any]] ?? []
    return items.compactMap { item -> (account: String, data: Data)? in
      guard let account = item[kSecAttrAccount as String] as? String,
            let data = item[kSecValueData as String] as? Data else { return nil }
      return (account: account, data: data)
    }
  }

  private func keychainDelete(service: String, account: String?) throws {
    let status = SecItemDelete(baseQuery(service: service, account: account) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw keychainError("delete", status)
    }
  }

  // MARK: Options

  private func readOptions() -> [String: Any] {
    guard let data = keychainGet(service: metaService, account: "options"),
          let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
    return d
  }

  private func writeOptions(_ options: [String: Any]) throws {
    guard let data = try? JSONSerialization.data(withJSONObject: options) else {
      throw vaultError("Could not encode autofill options")
    }
    try keychainSet(service: metaService, account: "options", data: data)
  }

  // Fails closed: no stored options means off (replaceAll and setOptions turn it on).
  private var autofillOn: Bool { (readOptions()["enabled"] as? Bool) == true }

  // MARK: Credential helpers

  private func sanitize(_ raw: [String: Any]) -> (meta: LoginMeta, secret: Data)? {
    guard let id = raw["id"] as? String, !id.isEmpty else { return nil }
    let apps = ((raw["appCerts"] as? [String: Any])?.keys).map { keys in
      keys.map(normalizeKey).filter { !$0.isEmpty }.sorted()
    } ?? []
    let meta = LoginMeta(
      id: id,
      label: raw["label"] as? String ?? "",
      username: raw["username"] as? String ?? "",
      websites: (raw["websites"] as? [Any])?.compactMap { $0 as? String } ?? [],
      apps: apps
    )
    var secret: [String: Any] = ["id": id, "password": raw["password"] as? String ?? ""]
    if let totp = raw["totp"] as? String, !totp.isEmpty { secret["totp"] = totp }
    guard let json = try? JSONSerialization.data(withJSONObject: secret) else { return nil }
    return (meta, json)
  }

  private func loadMeta(id: String) -> LoginMeta? {
    guard let data = keychainGet(service: indexService, account: id) else { return nil }
    return LoginMeta(data: data)
  }

  private func loadAllMeta() throws -> [LoginMeta] {
    try keychainAll(service: indexService).compactMap { LoginMeta(data: $0.data) }
  }

  private func loadPasskeyMeta(id: String) -> PasskeyMeta? {
    guard let data = keychainGet(service: passkeyIndexService, account: id) else { return nil }
    return PasskeyMeta(data: data)
  }

  private func loadAllPasskeyMeta() throws -> [PasskeyMeta] {
    try keychainAll(service: passkeyIndexService).compactMap { PasskeyMeta(data: $0.data) }
  }

  private func parsePasskey(_ raw: [String: Any]) -> (meta: PasskeyMeta, secret: Data)? {
    func optStr(_ k: String) -> String? {
      guard let s = raw[k] as? String, !s.isEmpty else { return nil }
      return s
    }
    guard let id = optStr("id"),
          let rpId = optStr("rpId"),
          let userHandle = optStr("userHandle"),
          let credentialId = optStr("credentialId"),
          let privateKeyB64 = optStr("privateKey"),
          base64UrlDecode(userHandle) != nil,
          base64UrlDecode(credentialId) != nil,
          let derData = Data(base64Encoded: privateKeyB64, options: .ignoreUnknownCharacters),
          (try? P256.Signing.PrivateKey(derRepresentation: derData)) != nil else {
      return nil
    }
    let cleanB64 = derData.base64EncodedString()
    guard let secretData = cleanB64.data(using: .utf8) else { return nil }
    let meta = PasskeyMeta(
      id: id,
      rpId: rpId,
      rpName: optStr("rpName"),
      userName: raw["userName"] as? String ?? "",
      userDisplayName: optStr("userDisplayName"),
      userHandle: userHandle,
      credentialId: credentialId,
      createdAt: (raw["createdAt"] as? NSNumber)?.int64Value ?? Int64(Date().timeIntervalSince1970 * 1000),
      lastUsedAt: (raw["lastUsedAt"] as? NSNumber)?.int64Value,
      origin: optStr("origin"),
      appPackage: optStr("appPackage"),
      appCertSha256: optStr("appCertSha256"),
      synced: true
    )
    return (meta, secretData)
  }

  @available(iOS 17.0, *)
  private func identities(_ meta: LoginMeta) -> [ASPasswordCredentialIdentity] {
    // Only web domains: app ids never become QuickType suggestions for a site.
    return webDomains(websites: meta.websites, apps: meta.apps).map { domain in
      ASPasswordCredentialIdentity(
        serviceIdentifier: ASCredentialServiceIdentifier(identifier: domain, type: .domain),
        user: meta.username,
        recordIdentifier: meta.id
      )
    }
  }

  @available(iOS 17.0, *)
  private func passkeyIdentity(_ meta: PasskeyMeta) -> ASPasskeyCredentialIdentity? {
    guard meta.appPackage == nil,
          let credId = base64UrlDecode(meta.credentialId), !credId.isEmpty,
          let userHandle = base64UrlDecode(meta.userHandle) else { return nil }
    return ASPasskeyCredentialIdentity(
      relyingPartyIdentifier: meta.rpId,
      userName: meta.userName,
      credentialID: credId,
      userHandle: userHandle,
      recordIdentifier: meta.id
    )
  }

  private var identitiesStale: Bool {
    get { UserDefaults.standard.bool(forKey: identitiesStaleKey) }
    set { UserDefaults.standard.set(newValue, forKey: identitiesStaleKey) }
  }

  /// Brings ASCredentialIdentityStore in line with the keychain index: an
  /// incremental change (`stale` out, `fresh` in), or a full rebuild when `full`,
  /// when an earlier change couldn't be applied, or when the store can't do
  /// incremental updates. While Secret Vault isn't the selected provider (saves
  /// would fail) or autofill is off, it only remembers to rebuild later.
  @available(iOS 17.0, *)
  private func syncIdentities(
    stale: [any ASCredentialIdentity],
    fresh: [any ASCredentialIdentity],
    full: Bool,
    done: @escaping (Error?) -> Void
  ) {
    guard autofillOn else {
      identitiesStale = true
      return done(nil)
    }
    let store = ASCredentialIdentityStore.shared
    let failed: (Error?) -> Error = { $0 ?? (vaultError("Could not update AutoFill suggestions") as Error) }
    store.getState { state in
      guard state.isEnabled else {
        self.identitiesStale = true
        return done(nil)
      }
      if full || self.identitiesStale || !state.supportsIncrementalUpdates {
        let all: [any ASCredentialIdentity]
        do {
          let passwords: [any ASCredentialIdentity] = try self.loadAllMeta().flatMap { self.identities($0) }
          let passkeys: [any ASCredentialIdentity] = try self.loadAllPasskeyMeta().compactMap { self.passkeyIdentity($0) }
          all = passwords + passkeys
        } catch {
          self.identitiesStale = true
          return done(error)
        }
        store.replaceCredentialIdentities(all) { ok, error in
          self.identitiesStale = !ok
          done(ok ? nil : failed(error))
        }
      } else if stale.isEmpty && fresh.isEmpty {
        done(nil)
      } else if stale.isEmpty {
        store.saveCredentialIdentities(fresh) { ok, error in
          if !ok { self.identitiesStale = true }
          done(ok ? nil : failed(error))
        }
      } else {
        store.removeCredentialIdentities(stale) { ok, error in
          guard ok else {
            self.identitiesStale = true
            return done(failed(error))
          }
          if fresh.isEmpty { return done(nil) }
          store.saveCredentialIdentities(fresh) { ok, error in
            if !ok { self.identitiesStale = true }
            done(ok ? nil : failed(error))
          }
        }
      }
    }
  }

  /// Removes every QuickType suggestion. While Secret Vault isn't the selected
  /// provider iOS shows none (and may refuse the call): that counts as done, and
  /// the removal is retried once it is selected.
  @available(iOS 17.0, *)
  private func removeAllIdentities(done: @escaping (Error?) -> Void) {
    let store = ASCredentialIdentityStore.shared
    store.getState { state in
      guard state.isEnabled else {
        self.identitiesStale = true
        return done(nil)
      }
      store.removeAllCredentialIdentities { ok, error in
        self.identitiesStale = !ok
        done(ok ? nil : (error ?? (vaultError("Could not remove AutoFill suggestions") as Error)))
      }
    }
  }

  /// Retries what couldn't run earlier, e.g. Secret Vault was chosen in Settings
  /// after the last replaceAll (rebuild), or after autofill was turned off (remove).
  private func resyncIdentitiesIfNeeded() {
    guard supported, identitiesStale else { return }
    if #available(iOS 17.0, *) {
      if autofillOn {
        syncIdentities(stale: [], fresh: [], full: true) { _ in }
      } else {
        removeAllIdentities { _ in }
      }
    }
  }

  private func store(_ raws: [[String: Any]], replace: Bool, promise: Promise) {
    guard supported, #available(iOS 17.0, *) else { return promise.resolve(nil) }
    var fresh: [any ASCredentialIdentity] = []
    // Identities for websites an updated entry no longer lists; left in place,
    // QuickType would keep offering the login on a domain the user removed.
    var stale: [any ASCredentialIdentity] = []
    do {
      if replace {
        try keychainDelete(service: credentialService, account: nil)
        try keychainDelete(service: indexService, account: nil)
        // Same as Android's replaceAll: mirroring logins means autofill is on.
        var options = readOptions()
        options["enabled"] = true
        if options["copyTotpAfterFill"] == nil { options["copyTotpAfterFill"] = true }
        try writeOptions(options)
      }
      for raw in raws {
        guard let c = sanitize(raw), let metaJson = c.meta.json() else { continue }
        if !replace, let old = loadMeta(id: c.meta.id) {
          stale.append(contentsOf: identities(old))
        }
        try keychainSet(service: credentialService, account: c.meta.id, data: c.secret)
        try keychainSet(service: indexService, account: c.meta.id, data: metaJson)
        fresh.append(contentsOf: identities(c.meta))
      }
    } catch {
      return promise.reject(error)
    }
    syncIdentities(stale: stale, fresh: fresh, full: replace) { error in
      if let error = error { promise.reject(error) } else { promise.resolve(nil) }
    }
  }

  // MARK: Helpers (Settings, Security-Scoped Backup Folder)

  private func openProviderSettings(_ promise: Promise) {
    DispatchQueue.main.async {
      if #available(iOS 18.0, *) {
        ASSettingsHelper.openCredentialProviderAppSettings { error in
          promise.resolve(error == nil)
        }
      } else if let url = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(url) { ok in promise.resolve(ok) }
      } else {
        promise.resolve(false)
      }
    }
  }

  private func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    let root = active?.windows.first { $0.isKeyWindow }?.rootViewController
      ?? active?.windows.first?.rootViewController
    var vc = root
    // A sheet that is closing can't present anything: the picker would never appear.
    while let presented = vc?.presentedViewController, !presented.isBeingDismissed {
      vc = presented
    }
    return vc
  }

  private func validateBackupName(_ raw: String) throws -> String {
    guard !raw.isEmpty,
          raw != ".",
          !raw.contains(".."),
          !raw.contains("/"),
          !raw.contains("\\"),
          !raw.contains("\0") else {
      throw vaultError("Invalid backup filename", code: 12)
    }
    return raw
  }

  private func withBackupFolder<T>(_ body: (URL) throws -> T) throws -> T {
    guard let data = UserDefaults.standard.data(forKey: autoBackupBookmarkKey) else {
      throw vaultError("No backup folder selected", code: 10)
    }
    var isStale = false
    let url = try URL(
      resolvingBookmarkData: data,
      options: [],
      relativeTo: nil,
      bookmarkDataIsStale: &isStale
    )
    // False for a folder that needs no scope (inside the app's own Documents). Where access really
    // is lost, reading or writing below fails and is reported.
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    if isStale,
       let refreshed = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
      UserDefaults.standard.set(refreshed, forKey: autoBackupBookmarkKey)
    }
    return try body(url)
  }

  // MARK: Module definition

  public func definition() -> ModuleDefinition {
    Name("VaultAutofill")

    OnAppEntersForeground {
      self.resyncIdentitiesIfNeeded()
    }

    // "Join on this phone" for Wi-Fi entries. NEHotspotConfiguration needs the
    // Hotspot Configuration entitlement, added only with IOS_WIFI_JOIN=1
    // (plugins/withIosWifiJoin.js sets Info.plist key SecretVaultWifiJoinEnabled).
    Function("canAddWifiNetwork") { () -> Bool in
      (Bundle.main.object(forInfoDictionaryKey: "SecretVaultWifiJoinEnabled") as? Bool) == true
    }

    AsyncFunction("addWifiNetwork") { (network: [String: Any], promise: Promise) in
      guard (Bundle.main.object(forInfoDictionaryKey: "SecretVaultWifiJoinEnabled") as? Bool) == true,
            let ssid = network["ssid"] as? String, !ssid.isEmpty else {
        promise.resolve("unsupported")
        return
      }
      let password = network["password"] as? String ?? ""
      let security = network["security"] as? String ?? "WPA"
      let config: NEHotspotConfiguration
      switch security {
      case "nopass": config = NEHotspotConfiguration(ssid: ssid)
      case "WEP": config = NEHotspotConfiguration(ssid: ssid, passphrase: password, isWEP: true)
      default: config = NEHotspotConfiguration(ssid: ssid, passphrase: password, isWEP: false)
      }
      config.hidden = network["hidden"] as? Bool ?? false
      // Saved like a network joined in Settings, not removed when the app quits.
      config.joinOnce = false
      NEHotspotConfigurationManager.shared.apply(config) { error in
        guard let error = error as NSError? else {
          promise.resolve("saved")
          return
        }
        guard error.domain == NEHotspotConfigurationErrorDomain,
              let code = NEHotspotConfigurationError(rawValue: error.code) else {
          promise.resolve("failed")
          return
        }
        switch code {
        case .userDenied: promise.resolve("cancelled")
        case .alreadyAssociated: promise.resolve("exists")
        case .invalidWPAPassphrase, .invalidWEPPassphrase, .invalidSSID: promise.resolve("unsupported")
        default: promise.resolve("failed")
        }
      }
    }

    Function("isSupported") { () -> Bool in
      return self.supported
    }

    // For the vault password's waits: keeps counting while the phone sleeps (clock.ts).
    Function("elapsedRealtimeMs") { () -> Double in
      return Double(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1_000_000
    }

    AsyncFunction("isServiceSelected") { (promise: Promise) in
      guard self.supported else { return promise.resolve(false) }
      ASCredentialIdentityStore.shared.getState { state in
        // Just chosen in Settings: register the suggestions skipped while it wasn't.
        if state.isEnabled { self.resyncIdentitiesIfNeeded() }
        promise.resolve(state.isEnabled)
      }
    }

    AsyncFunction("openSettings") { (promise: Promise) in
      self.openProviderSettings(promise)
    }

    AsyncFunction("replaceAll") { (credentials: [[String: Any]], promise: Promise) in
      self.store(credentials, replace: true, promise: promise)
    }

    AsyncFunction("upsert") { (credential: [String: Any], promise: Promise) in
      self.store([credential], replace: false, promise: promise)
    }

    AsyncFunction("upsertMany") { (credentials: [[String: Any]], promise: Promise) in
      self.store(credentials, replace: false, promise: promise)
    }

    AsyncFunction("remove") { (id: String, promise: Promise) in
      guard self.supported, #available(iOS 17.0, *) else { return promise.resolve(nil) }
      let stale: [any ASCredentialIdentity] = self.loadMeta(id: id).map { self.identities($0) } ?? []
      do {
        try self.keychainDelete(service: credentialService, account: id)
        try self.keychainDelete(service: indexService, account: id)
      } catch {
        return promise.reject(error)
      }
      self.syncIdentities(stale: stale, fresh: [], full: false) { error in
        if let error = error { promise.reject(error) } else { promise.resolve(nil) }
      }
    }

    // Rejects unless everything is gone, so JS keeps the Autofill switch on after a
    // failed wipe instead of leaving stale passwords fillable.
    AsyncFunction("clear") { (promise: Promise) in
      guard self.supported, #available(iOS 17.0, *) else { return promise.resolve(nil) }
      var firstError: Error?
      for service in [
        credentialService,
        indexService,
        passkeyIndexService,
        passkeySecretService,
        metaService,
        usageService,
      ] {
        do {
          try self.keychainDelete(service: service, account: nil)
        } catch {
          if firstError == nil { firstError = error }
        }
      }
      self.removeAllIdentities { error in
        if let error = firstError ?? error { promise.reject(error) } else { promise.resolve(nil) }
      }
    }

    // ---- Credential Provider / Passkeys (iOS 17+) ----

    Function("isCredentialProviderSupported") { () -> Bool in
      return self.supported
    }

    AsyncFunction("isCredentialProviderEnabled") { (promise: Promise) in
      guard self.supported else { return promise.resolve(false) }
      ASCredentialIdentityStore.shared.getState { state in
        if state.isEnabled { self.resyncIdentitiesIfNeeded() }
        promise.resolve(state.isEnabled)
      }
    }

    AsyncFunction("openCredentialProviderSettings") { (promise: Promise) in
      self.openProviderSettings(promise)
    }

    AsyncFunction("getUnsyncedPasskeys") { () throws -> [[String: Any]] in
      guard self.supported else { return [] }
      var out: [[String: Any]] = []
      for meta in try self.loadAllPasskeyMeta() where !meta.synced {
        guard let secretData = try self.keychainGetStrict(service: passkeySecretService, account: meta.id),
              let privateKey = String(data: secretData, encoding: .utf8), !privateKey.isEmpty else {
          continue
        }
        var dict: [String: Any] = [
          "id": meta.id,
          "rpId": meta.rpId,
          "userName": meta.userName,
          "userHandle": meta.userHandle,
          "credentialId": meta.credentialId,
          "privateKey": privateKey,
          "createdAt": Double(meta.createdAt),
        ]
        if let rpName = meta.rpName { dict["rpName"] = rpName }
        if let userDisplayName = meta.userDisplayName { dict["userDisplayName"] = userDisplayName }
        if let lastUsedAt = meta.lastUsedAt { dict["lastUsedAt"] = Double(lastUsedAt) }
        if let origin = meta.origin { dict["origin"] = origin }
        if let appPackage = meta.appPackage { dict["appPackage"] = appPackage }
        if let appCertSha256 = meta.appCertSha256 { dict["appCertSha256"] = appCertSha256 }
        out.append(dict)
      }
      return out
    }

    AsyncFunction("markPasskeysSynced") { (ids: [String]) throws in
      guard self.supported, !ids.isEmpty else { return }
      for id in Set(ids) {
        guard let data = try self.keychainGetStrict(service: passkeyIndexService, account: id),
              var meta = PasskeyMeta(data: data),
              !meta.synced else { continue }
        meta.synced = true
        if let encoded = meta.json() {
          try self.keychainSet(service: passkeyIndexService, account: id, data: encoded)
        }
      }
    }

    AsyncFunction("upsertPasskeys") { (passkeys: [[String: Any]], promise: Promise) in
      guard self.supported, #available(iOS 17.0, *) else { return promise.resolve(nil) }
      var stale: [any ASCredentialIdentity] = []
      var fresh: [any ASCredentialIdentity] = []
      do {
        for raw in passkeys {
          guard var parsed = self.parsePasskey(raw) else { continue }
          if let old = self.loadPasskeyMeta(id: parsed.meta.id) {
            if let oldIdentity = self.passkeyIdentity(old) { stale.append(oldIdentity) }
            if let oldUsed = old.lastUsedAt {
              parsed.meta.lastUsedAt = max(parsed.meta.lastUsedAt ?? oldUsed, oldUsed)
            }
          }
          guard let metaJson = parsed.meta.json() else { continue }
          try self.keychainSet(service: passkeySecretService, account: parsed.meta.id, data: parsed.secret)
          try self.keychainSet(service: passkeyIndexService, account: parsed.meta.id, data: metaJson)
          if let newIdentity = self.passkeyIdentity(parsed.meta) { fresh.append(newIdentity) }
        }
      } catch {
        return promise.reject(error)
      }
      self.syncIdentities(stale: stale, fresh: fresh, full: false) { error in
        if let error = error { promise.reject(error) } else { promise.resolve(nil) }
      }
    }

    AsyncFunction("removePasskey") { (id: String, promise: Promise) in
      guard self.supported, #available(iOS 17.0, *) else { return promise.resolve(nil) }
      let stale: [any ASCredentialIdentity] = self.loadPasskeyMeta(id: id).flatMap { self.passkeyIdentity($0) }.map { [$0] } ?? []
      do {
        try self.keychainDelete(service: passkeySecretService, account: id)
        try self.keychainDelete(service: passkeyIndexService, account: id)
      } catch {
        return promise.reject(error)
      }
      self.syncIdentities(stale: stale, fresh: [], full: false) { error in
        if let error = error { promise.reject(error) } else { promise.resolve(nil) }
      }
    }

    AsyncFunction("copySensitive") { (text: String, clearAfterMs: Double, promise: Promise) in
      DispatchQueue.main.async {
        self.clearTimer?.invalidate()
        self.clearTimer = nil
        let ms = max(clearAfterMs, 0)
        var options: [UIPasteboard.OptionsKey: Any] = [.localOnly: true]
        if ms > 0 {
          options[.expirationDate] = Date().addingTimeInterval(ms / 1000.0)
        }
        UIPasteboard.general.setItems(
          [[UTType.utf8PlainText.identifier: text]],
          options: options
        )
        let count = UIPasteboard.general.changeCount
        self.lastCopyChangeCount = count
        if ms > 0 {
          self.clearTimer = Timer.scheduledTimer(withTimeInterval: ms / 1000.0, repeats: false) { [weak self] _ in
            guard let self = self else { return }
            self.clearTimer = nil
            if self.lastCopyChangeCount == count {
              self.lastCopyChangeCount = nil
              if UIPasteboard.general.changeCount == count {
                UIPasteboard.general.items = []
              }
            }
          }
        }
        promise.resolve(true)
      }
    }

    AsyncFunction("clearSensitive") { (promise: Promise) in
      DispatchQueue.main.async {
        self.clearTimer?.invalidate()
        self.clearTimer = nil
        if let expected = self.lastCopyChangeCount {
          self.lastCopyChangeCount = nil
          if UIPasteboard.general.changeCount == expected {
            UIPasteboard.general.items = []
          }
        }
        promise.resolve(true)
      }
    }

    AsyncFunction("scheduleReminders") { (timesMs: [Double], promise: Promise) in
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: reminderIds)
      let now = Date()
      let dates = timesMs.map { Date(timeIntervalSince1970: $0 / 1000.0) }.filter { $0 > now }.sorted()
      let group = DispatchGroup()
      var failure: Error?
      for (identifier, date) in zip(reminderIds, dates) {
        let content = UNMutableNotificationContent()
        content.title = "Secret Vault"
        content.body = reminderText
        let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
        group.enter()
        center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: trigger)) { error in
          DispatchQueue.main.async {
            if let error = error { failure = error }
            group.leave()
          }
        }
      }
      group.notify(queue: .main) {
        if let failure = failure { promise.reject(failure) } else { promise.resolve(nil) }
      }
    }

    AsyncFunction("cancelReminders") { () -> Void in
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: reminderIds)
      center.removeDeliveredNotifications(withIdentifiers: reminderIds)
    }

    AsyncFunction("getNotificationPermission") { (promise: Promise) in
      self.notificationPermission(promise)
    }

    // iOS asks only once; afterwards this just reports the state.
    AsyncFunction("requestNotificationPermission") { (promise: Promise) in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { _, _ in
        self.notificationPermission(promise)
      }
    }

    // `enabled` (the app's Autofill switch) is stored where the extension checks
    // it: while false the extension offers and fills nothing, and QuickType
    // suggestions are removed. Omitted keys keep their stored value.
    AsyncFunction("setOptions") { (options: [String: Any], promise: Promise) in
      guard self.supported, #available(iOS 17.0, *) else { return promise.resolve(nil) }
      var stored = self.readOptions()
      if let copyTotp = options["copyTotpAfterFill"] as? Bool { stored["copyTotpAfterFill"] = copyTotp }
      if stored["copyTotpAfterFill"] == nil { stored["copyTotpAfterFill"] = true }
      let wasOn = (stored["enabled"] as? Bool) == true
      if let enabled = options["enabled"] as? Bool { stored["enabled"] = enabled }
      let isOn = (stored["enabled"] as? Bool) == true
      do {
        try self.writeOptions(stored)
      } catch {
        return promise.reject(error)
      }
      if !isOn {
        // Rebuilt from the keychain index when autofill is turned back on.
        self.removeAllIdentities { error in
          if let error = error { promise.reject(error) } else { promise.resolve(nil) }
        }
      } else if !wasOn || self.identitiesStale {
        self.syncIdentities(stale: [], fresh: [], full: true) { error in
          if let error = error { promise.reject(error) } else { promise.resolve(nil) }
        }
      } else {
        promise.resolve(nil)
      }
    }

    AsyncFunction("getPendingSaves") { () -> [[String: Any]] in
      return []
    }

    AsyncFunction("discardPendingSave") { (id: String) in
    }

    AsyncFunction("consumeUsageEvents") { () throws -> [[String: Any]] in
      guard self.supported else { return [] }
      var events: [[String: Any]] = []
      // One list item written by earlier extension builds.
      if let data = self.keychainGet(service: metaService, account: "usage") {
        if let old = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] {
          events.append(contentsOf: old)
        }
        try? self.keychainDelete(service: metaService, account: "usage")
      }
      // Delete exactly the items read: a fill recorded meanwhile stays for next time.
      for item in try self.keychainAll(service: usageService) {
        if let event = (try? JSONSerialization.jsonObject(with: item.data)) as? [String: Any],
           event["id"] is String {
          events.append(event)
        }
        try? self.keychainDelete(service: usageService, account: item.account)
      }
      return events
    }

    AsyncFunction("deriveKeyPbkdf2") { (password: String, saltBase64: String, iterations: Int) -> String in
      // CommonCrypto takes a UInt32 round count; validate instead of trapping.
      guard iterations >= 1, iterations <= Int(UInt32.max) else {
        throw vaultError("Invalid iteration count", code: 3)
      }
      guard let salt = Data(base64Encoded: saltBase64), !salt.isEmpty, salt.count <= 1024 else {
        throw vaultError("Invalid salt", code: 1)
      }
      let pw: [Int8] = Array(password.utf8).map { Int8(bitPattern: $0) }
      let saltBytes = [UInt8](salt)
      var derived = [UInt8](repeating: 0, count: 32)
      let status = CCKeyDerivationPBKDF(
        CCPBKDFAlgorithm(kCCPBKDF2),
        pw, pw.count,
        saltBytes, saltBytes.count,
        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
        UInt32(iterations),
        &derived, derived.count
      )
      guard status == Int32(kCCSuccess) else {
        throw vaultError("PBKDF2 failed", code: 2)
      }
      return Data(derived).base64EncodedString()
    }

    // ---- Security-scoped backup folder picker ----

    AsyncFunction("pickBackupFolder") { (promise: Promise) in
      DispatchQueue.main.async {
        self.folderPickerPromise?.resolve(nil)
        self.folderPickerPromise = nil
        self.folderPickerDelegate = nil

        guard let presenter = self.topViewController() else {
          promise.resolve(nil)
          return
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        picker.allowsMultipleSelection = false
        let delegate = BackupFolderPickerDelegate { [weak self] url in
          guard let self = self else { return }
          self.folderPickerDelegate = nil
          let pending = self.folderPickerPromise
          self.folderPickerPromise = nil
          guard let url = url else {
            pending?.resolve(nil)
            return
          }
          let accessing = url.startAccessingSecurityScopedResource()
          defer { if accessing { url.stopAccessingSecurityScopedResource() } }
          do {
            let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            let name = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
            let label = name.isEmpty ? "Files" : "Files › \(name)"
            UserDefaults.standard.set(bookmark, forKey: autoBackupBookmarkKey)
            UserDefaults.standard.set(label, forKey: autoBackupLabelKey)
            pending?.resolve(["uri": backupBookmarkUri, "label": label])
          } catch {
            pending?.reject(error)
          }
        }
        picker.delegate = delegate
        picker.presentationController?.delegate = delegate
        self.folderPickerDelegate = delegate
        self.folderPickerPromise = promise
        presenter.present(picker, animated: true)
      }
    }

    AsyncFunction("getBackupFolderLabel") { () -> String? in
      guard UserDefaults.standard.data(forKey: autoBackupBookmarkKey) != nil else { return nil }
      return UserDefaults.standard.string(forKey: autoBackupLabelKey)
    }

    AsyncFunction("listBackupFolder") { () throws -> [String] in
      try self.withBackupFolder { folderUrl in
        let items = try FileManager.default.contentsOfDirectory(
          at: folderUrl,
          includingPropertiesForKeys: [.isRegularFileKey],
          options: [.skipsHiddenFiles]
        )
        return items.compactMap { url -> String? in
          let name = url.lastPathComponent
          guard !name.isEmpty, !name.contains("/"), !name.contains("..") else { return nil }
          return "\(backupBookmarkUri)/\(name)"
        }
      }
    }

    AsyncFunction("writeBackupFile") { (name: String, content: String) throws -> String in
      let validName = try self.validateBackupName(name)
      return try self.withBackupFolder { folderUrl in
        let fileUrl = folderUrl.appendingPathComponent(validName, isDirectory: false)
        guard let data = content.data(using: .utf8) else {
          throw vaultError("Could not encode backup file", code: 13)
        }
        try data.write(to: fileUrl, options: .atomic)
        return "\(backupBookmarkUri)/\(validName)"
      }
    }

    AsyncFunction("deleteBackupFile") { (uriOrName: String) throws -> Bool in
      let rawName = uriOrName.hasPrefix("\(backupBookmarkUri)/")
        ? String(uriOrName.dropFirst("\(backupBookmarkUri)/".count))
        : uriOrName
      let validName = try self.validateBackupName(rawName)
      return try self.withBackupFolder { folderUrl in
        let fileUrl = folderUrl.appendingPathComponent(validName, isDirectory: false)
        if FileManager.default.fileExists(atPath: fileUrl.path) {
          try FileManager.default.removeItem(at: fileUrl)
        }
        return true
      }
    }
  }
}
