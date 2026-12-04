import Constants from 'expo-constants';
import { Platform } from 'react-native';
import type { DiagnosticContext } from './report';

/** App version, build, app id, OS and phone model for a report. Nothing about the vault. */
export function diagnosticContext(now = Date.now()): DiagnosticContext {
  const config = Constants.expoConfig;
  const constants = Platform.constants as Record<string, unknown>;
  const str = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined);
  if (Platform.OS === 'android') {
    const brand = str(constants.Manufacturer) ?? str(constants.Brand);
    const model = str(constants.Model);
    return {
      appName: config?.name ?? 'Secret Vault',
      appId: config?.android?.package,
      version: config?.version,
      build: str(config?.android?.versionCode),
      os: `Android ${str(constants.Release) ?? '?'} (API ${Platform.Version})`,
      device: [brand, model].filter(Boolean).join(' ') || undefined,
      generatedAt: now,
    };
  }
  return {
    appName: config?.name ?? 'Secret Vault',
    appId: config?.ios?.bundleIdentifier,
    version: config?.version,
    build: config?.ios?.buildNumber,
    os: `${str(constants.systemName) ?? Platform.OS} ${str(constants.osVersion) ?? String(Platform.Version)}`,
    device: str(constants.interfaceIdiom),
    generatedAt: now,
  };
}
