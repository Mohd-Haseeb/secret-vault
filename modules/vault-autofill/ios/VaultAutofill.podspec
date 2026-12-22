Pod::Spec.new do |s|
  s.name           = 'VaultAutofill'
  s.version        = '1.0.0'
  s.summary        = 'Secret Vault iOS AutoFill bridge, secure clipboard and PBKDF2'
  s.description    = 'Local Expo module for Secret Vault.'
  s.license        = 'MIT'
  s.author         = 'Secret Vault'
  s.homepage       = 'https://example.invalid'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://example.invalid/secret-vault.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'NetworkExtension', 'UserNotifications'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
