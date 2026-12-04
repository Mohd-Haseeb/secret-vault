Pod::Spec.new do |s|
  s.name           = 'VaultAutofill'
  s.version        = '1.0.0'
  s.summary        = 'Secret Vault iOS AutoFill bridge, secure clipboard, PBKDF2 and Argon2id'
  s.description    = 'Local Expo module for Secret Vault.'
  s.license        = 'MIT'
  s.author         = 'Secret Vault'
  s.homepage       = 'https://example.invalid'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://example.invalid/secret-vault.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # libsodium (crypto_pwhash Argon2id) for v2 backups; local computation only.
  s.dependency 'Sodium', '~> 0.9.1'
  s.frameworks = 'NetworkExtension'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    # `import Sodium` loads its Clibsodium module; the Sodium pod only adds this path to its
    # own target and the app target, not to pods that depend on it.
    'SWIFT_INCLUDE_PATHS' => '$(inherited) "${PODS_XCFRAMEWORKS_BUILD_DIR}/Clibsodium"'
  }
end
