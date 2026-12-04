import AuthenticationServices
import CryptoKit
import Foundation
import LocalAuthentication
import UIKit

// Credential provider for Secret Vault. The app (module VaultAutofill) mirrors each
// login into the shared keychain group as two items: non-secret metadata
// (indexService) and the password/TOTP (credentialService). The list is built from
// metadata only; a password is read after device-owner authentication, for the
// login being filled. The silent path is always refused, and nothing is offered
// while the app's Autofill switch is off.

private let credentialService = "secret-vault-autofill"
private let indexService = "secret-vault-autofill-index"
private let metaService = "secret-vault-autofill-meta"
private let usageService = "secret-vault-autofill-usage"

// Websites and apps share one list ("github.com", "com.instagram.android").
// Port of isAppPackage in src/components/entry/sites.ts: keep both sets identical
// to that file (and to modules/vault-autofill/ios/VaultAutofillModule.swift).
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

/// Non-secret metadata of a login. `domains` are its websites minus app ids (a key
/// of the entry's appCerts is always an app); only these are matched against the
/// page, so an app id never matches a web domain.
private struct StoredLogin {
  let id: String
  let label: String
  let username: String
  let domains: [String]

  init?(data: Data) {
    guard let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = d["id"] as? String, !id.isEmpty else { return nil }
    self.id = id
    label = d["label"] as? String ?? ""
    username = d["username"] as? String ?? ""
    let websites = (d["websites"] as? [Any])?.compactMap { $0 as? String } ?? []
    let apps = Set(((d["apps"] as? [Any])?.compactMap { $0 as? String } ?? []).map(normalizeKey))
    var domains: [String] = []
    for site in websites {
      let key = normalizeKey(site)
      if key.isEmpty || apps.contains(key) || isAppPackage(key) { continue }
      let host = normalizeHost(site)
      if host.contains("."), !domains.contains(host) { domains.append(host) }
    }
    self.domains = domains
  }

  var displayName: String { label.isEmpty ? username : label }
}

private struct StoredSecret {
  let password: String
  let totp: String?

  init?(data: Data) {
    guard let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let password = d["password"] as? String else { return nil }
    self.password = password
    totp = d["totp"] as? String
  }
}

private enum SharedKeychain {
  // "<team prefix><app bundle id>.shared", the group plugins/withIosAutofill.js and
  // expo-target.config.js derive from the app's bundle id (so each variant has its
  // own). This extension's bundle id is "<app bundle id>.autofill". Nil (nothing
  // read or written) when either piece is missing.
  static let group: String? = {
    let prefix = Bundle.main.object(forInfoDictionaryKey: "SecretVaultAppIdentifierPrefix") as? String
    guard let prefix = prefix, !prefix.isEmpty, !prefix.contains("$("),
          let bundleId = Bundle.main.bundleIdentifier, bundleId.hasSuffix(".autofill") else { return nil }
    return prefix + String(bundleId.dropLast(".autofill".count)) + ".shared"
  }()

  static func query(service: String, account: String?) -> [String: Any]? {
    guard let g = group else { return nil }
    var q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccessGroup as String: g,
    ]
    if let account = account { q[kSecAttrAccount as String] = account }
    return q
  }

  static func read(service: String, account: String) -> Data? {
    guard var q = query(service: service, account: account) else { return nil }
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
    return out as? Data
  }

  static func loadLogin(id: String) -> StoredLogin? {
    guard let data = read(service: indexService, account: id) else { return nil }
    return StoredLogin(data: data)
  }

  // Metadata only: no password is read to build the list.
  static func loadAllLogins() -> [StoredLogin] {
    guard var q = query(service: indexService, account: nil) else { return [] }
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitAll
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
          let items = out as? [Data] else { return [] }
    return items.compactMap { StoredLogin(data: $0) }
      .sorted { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
  }

  static func loadSecret(id: String) -> StoredSecret? {
    guard let data = read(service: credentialService, account: id) else { return nil }
    return StoredSecret(data: data)
  }

  private static func options() -> [String: Any] {
    guard let data = read(service: metaService, account: "options"),
          let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
    return d
  }

  // The app's Autofill switch. Fails closed when the app hasn't written it.
  static func autofillEnabled() -> Bool {
    return (options()["enabled"] as? Bool) == true
  }

  static func copyTotpEnabled() -> Bool {
    return (options()["copyTotpAfterFill"] as? Bool) ?? true
  }

  // One item per fill, drained by the app's consumeUsageEvents(). A new item per
  // event (never read-modify-write) so the app deleting events can't drop this one.
  static func recordUsage(id: String) {
    guard var q = query(service: usageService, account: UUID().uuidString),
          let data = try? JSONSerialization.data(
            withJSONObject: ["id": id, "at": Int(Date().timeIntervalSince1970 * 1000)]
          ) else { return }
    q[kSecValueData as String] = data
    q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    SecItemAdd(q as CFDictionary, nil)
  }
}

// Same exact-or-subdomain rule as CredentialMatcher.kt: the anti-phishing boundary.
// Only domain-classified websites take part; app ids never match a web domain.
private func matches(_ login: StoredLogin, domains: [String]) -> Bool {
  for raw in domains {
    let host = normalizeHost(raw)
    if host.isEmpty { continue }
    for w in login.domains where host == w || host.hasSuffix("." + w) { return true }
  }
  return false
}

// RFC 6238 TOTP from an otpauth:// URI.
private enum Totp {
  static func code(from uri: String, at date: Date = Date()) -> String? {
    guard let comps = URLComponents(string: uri) else { return nil }
    func param(_ name: String) -> String? { comps.queryItems?.first { $0.name.lowercased() == name }?.value }
    guard let secretText = param("secret"), let key = base32Decode(secretText), !key.isEmpty else { return nil }
    let digits = min(max(Int(param("digits") ?? "") ?? 6, 6), 8)
    let period = max(Int(param("period") ?? "") ?? 30, 1)
    let algorithm = (param("algorithm") ?? "SHA1").uppercased()
    var counter = UInt64(date.timeIntervalSince1970) / UInt64(period)
    var message = Data()
    for _ in 0..<8 { message.insert(UInt8(counter & 0xff), at: 0); counter >>= 8 }
    let symmetricKey = SymmetricKey(data: key)
    let mac: [UInt8]
    switch algorithm {
    case "SHA256": mac = Array(HMAC<SHA256>.authenticationCode(for: message, using: symmetricKey))
    case "SHA512": mac = Array(HMAC<SHA512>.authenticationCode(for: message, using: symmetricKey))
    default: mac = Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: symmetricKey))
    }
    let offset = Int(mac[mac.count - 1] & 0x0f)
    let binary = (UInt32(mac[offset] & 0x7f) << 24)
      | (UInt32(mac[offset + 1]) << 16)
      | (UInt32(mac[offset + 2]) << 8)
      | UInt32(mac[offset + 3])
    var divisor: UInt32 = 1
    for _ in 0..<digits { divisor *= 10 }
    let value = String(binary % divisor)
    return String(repeating: "0", count: max(0, digits - value.count)) + value
  }

  static func base32Decode(_ text: String) -> Data? {
    let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    var buffer: UInt32 = 0
    var bits = 0
    var out = Data()
    for ch in text.uppercased() where ch != "=" && ch != " " && ch != "-" {
      guard let idx = alphabet.firstIndex(of: ch) else { return nil }
      buffer = (buffer << 5) | UInt32(idx)
      bits += 5
      if bits >= 8 {
        bits -= 8
        out.append(UInt8((buffer >> UInt32(bits)) & 0xff))
      }
    }
    return out
  }
}

class CredentialProviderViewController: ASCredentialProviderViewController,
  UITableViewDataSource, UITableViewDelegate
{
  private var suggested: [StoredLogin] = []
  private var others: [StoredLogin] = []
  /// Hosts of the page asking, for the "isn't saved for" warning.
  private var requestedDomains: [String] = []
  private var emptyTitle = "No saved logins"
  private let tableView = UITableView(frame: .zero, style: .insetGrouped)
  /// The extension context must be completed or cancelled exactly once; a second tap on a
  /// row (or Cancel after a pick) must not call it again.
  private var finished = false

  // MARK: Silent path: always require our auth UI.

  private func requireInteraction() {
    guard !finished else { return }
    finished = true
    extensionContext.cancelRequest(
      withError: NSError(
        domain: ASExtensionErrorDomain,
        code: ASExtensionError.Code.userInteractionRequired.rawValue
      )
    )
  }

  private func cancel(_ code: ASExtensionError.Code = .userCanceled) {
    guard !finished else { return }
    finished = true
    extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: code.rawValue))
  }

  override func provideCredentialWithoutUserInteraction(for credentialRequest: ASCredentialRequest) {
    requireInteraction()
  }

  override func provideCredentialWithoutUserInteraction(for credentialIdentity: ASPasswordCredentialIdentity) {
    requireInteraction()
  }

  // MARK: Single credential

  override func prepareInterfaceToProvideCredential(for credentialRequest: ASCredentialRequest) {
    guard let identity = credentialRequest.credentialIdentity as? ASPasswordCredentialIdentity else {
      return cancel(.failed)
    }
    fill(identity)
  }

  override func prepareInterfaceToProvideCredential(for credentialIdentity: ASPasswordCredentialIdentity) {
    fill(credentialIdentity)
  }

  private func fill(_ identity: ASPasswordCredentialIdentity) {
    guard SharedKeychain.autofillEnabled() else { return cancel(.credentialIdentityNotFound) }
    let fallbackLabel = identity.user
    guard let id = identity.recordIdentifier, let login = SharedKeychain.loadLogin(id: id) else {
      return cancel(.credentialIdentityNotFound)
    }
    // The identity store can lag behind edits; only fill when the login still
    // lists the domain this identity was offered for.
    let service = identity.serviceIdentifier
    let domain = service.type == .URL ? (URL(string: service.identifier)?.host ?? "") : service.identifier
    guard matches(login, domains: [domain]) else {
      return cancel(.credentialIdentityNotFound)
    }
    authenticate(reason: "Fill \(login.label.isEmpty ? fallbackLabel : login.label)") { [weak self] ok in
      guard let self = self else { return }
      if ok { self.complete(with: login) } else { self.cancel(.userCanceled) }
    }
  }

  // MARK: Credential list

  override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
    view.backgroundColor = .systemBackground
    guard SharedKeychain.autofillEnabled() else {
      emptyTitle = "Autofill is off. Turn it on in Secret Vault's settings."
      return showList()
    }
    authenticate(reason: "Choose a login to fill") { [weak self] ok in
      guard let self = self else { return }
      guard ok else { return self.cancel(.userCanceled) }
      let domains = serviceIdentifiers.compactMap { id -> String? in
        switch id.type {
        case .domain: return id.identifier
        case .URL: return URL(string: id.identifier)?.host
        @unknown default: return nil
        }
      }
      self.requestedDomains = domains.map(normalizeHost).filter { !$0.isEmpty }
      let all = SharedKeychain.loadAllLogins()
      self.suggested = all.filter { matches($0, domains: domains) }
      let suggestedIds = Set(self.suggested.map { $0.id })
      self.others = all.filter { !suggestedIds.contains($0.id) }
      self.showList()
    }
  }

  private func showList() {
    let bar = UINavigationBar()
    let item = UINavigationItem(title: "Secret Vault")
    item.leftBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .cancel, target: self, action: #selector(cancelTapped))
    bar.items = [item]
    bar.translatesAutoresizingMaskIntoConstraints = false
    tableView.translatesAutoresizingMaskIntoConstraints = false
    tableView.dataSource = self
    tableView.delegate = self
    view.addSubview(bar)
    view.addSubview(tableView)
    NSLayoutConstraint.activate([
      bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      tableView.topAnchor.constraint(equalTo: bar.bottomAnchor),
      tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    tableView.reloadData()
  }

  @objc private func cancelTapped() { cancel(.userCanceled) }

  private func logins(in section: Int) -> [StoredLogin] {
    if suggested.isEmpty { return others }
    return section == 0 ? suggested : others
  }

  /// Rows of "All logins": not saved for the page asking.
  private func isSuggested(section: Int) -> Bool {
    return !suggested.isEmpty && section == 0
  }

  func numberOfSections(in tableView: UITableView) -> Int {
    return suggested.isEmpty ? 1 : (others.isEmpty ? 1 : 2)
  }

  func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
    if suggested.isEmpty { return others.isEmpty ? emptyTitle : "All logins" }
    return section == 0 ? "Suggested" : "All logins"
  }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    return logins(in: section).count
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
    let login = logins(in: indexPath.section)[indexPath.row]
    cell.textLabel?.text = login.displayName
    cell.detailTextLabel?.text = login.username
    return cell
  }

  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    let login = logins(in: indexPath.section)[indexPath.row]
    if isSuggested(section: indexPath.section) {
      complete(with: login)
    } else {
      confirmFillAnyway(login)
    }
  }

  // Same as Android's "Fill anyway?": a login picked from "All logins" isn't saved
  // for this site, which may be a look-alike page.
  private func confirmFillAnyway(_ login: StoredLogin) {
    let site = requestedDomains.first.map { "\"\($0)\"" } ?? "this site or app"
    let alert = UIAlertController(
      title: "Fill anyway?",
      message: "\(login.displayName) isn't saved for \(site). If this is a fake site, filling it gives away your password.",
      preferredStyle: .alert
    )
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Fill anyway", style: .destructive) { [weak self] _ in
      self?.complete(with: login)
    })
    present(alert, animated: true)
  }

  // MARK: Completion

  // Called only after device-owner authentication; this is the one place a
  // password is read.
  private func complete(with login: StoredLogin) {
    guard !finished else { return }
    guard SharedKeychain.autofillEnabled(), let secret = SharedKeychain.loadSecret(id: login.id) else {
      return cancel(.credentialIdentityNotFound)
    }
    if let totp = secret.totp, SharedKeychain.copyTotpEnabled(), let code = Totp.code(from: totp) {
      UIPasteboard.general.setItems(
        [["public.utf8-plain-text": code]],
        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(60)]
      )
    }
    SharedKeychain.recordUsage(id: login.id)
    finished = true
    extensionContext.completeRequest(
      withSelectedCredential: ASPasswordCredential(user: login.username, password: secret.password),
      completionHandler: nil
    )
  }

  // MARK: Auth

  private func authenticate(reason: String, completion: @escaping (Bool) -> Void) {
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
      return DispatchQueue.main.async { completion(false) }
    }
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
      DispatchQueue.main.async { completion(ok) }
    }
  }
}
