import ExpoModulesCore
import AuthenticationServices
import CommonCrypto
import Foundation
import NetworkExtension
import UIKit
import UniformTypeIdentifiers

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
private let metaService = "secret-vault-autofill-meta"
private let usageService = "secret-vault-autofill-usage"
private let identitiesStaleKey = "SecretVaultAutofillIdentitiesStale"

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

public class VaultAutofillModule: Module {
  private var buildEnabled: Bool {
    (Bundle.main.object(forInfoDictionaryKey: "SecretVaultAutofillEnabled") as? Bool) == true
      && accessGroup != nil
  }

  private var accessGroup: String? {
    let group = Bundle.main.object(forInfoDictionaryKey: "SecretVaultKeychainGroup") as? String
    guard let group = group, !group.isEmpty, !group.contains("$(") else { return nil }
    return group
  }

  private var supported: Bool {
    if #available(iOS 17.0, *) { return buildEnabled }
    return false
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
    stale: [ASPasswordCredentialIdentity],
    fresh: [ASPasswordCredentialIdentity],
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
        let all: [ASPasswordCredentialIdentity]
        do {
          all = try self.loadAllMeta().flatMap { self.identities($0) }
        } catch {
          self.identitiesStale = true
          return done(error)
        }
        store.replaceCredentialIdentities(with: all) { ok, error in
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
    var fresh: [ASPasswordCredentialIdentity] = []
    // Identities for websites an updated entry no longer lists; left in place,
    // QuickType would keep offering the login on a domain the user removed.
    var stale: [ASPasswordCredentialIdentity] = []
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

    AsyncFunction("isServiceSelected") { (promise: Promise) in
      guard self.supported else { return promise.resolve(false) }
      ASCredentialIdentityStore.shared.getState { state in
        // Just chosen in Settings: register the suggestions skipped while it wasn't.
        if state.isEnabled { self.resyncIdentitiesIfNeeded() }
        promise.resolve(state.isEnabled)
      }
    }

    AsyncFunction("openSettings") { (promise: Promise) in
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
      let stale = self.loadMeta(id: id).map { self.identities($0) } ?? []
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
      for service in [credentialService, indexService, metaService, usageService] {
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

    AsyncFunction("copySensitive") { (text: String, clearAfterMs: Double, promise: Promise) in
      DispatchQueue.main.async {
        let expiry = Date().addingTimeInterval(max(clearAfterMs, 0) / 1000.0)
        UIPasteboard.general.setItems(
          [[UTType.plainText.identifier: text]],
          options: [.localOnly: true, .expirationDate: expiry]
        )
        promise.resolve(true)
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
  }
}
