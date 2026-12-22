export const FIREFOX_ID: string;
export const FIREFOX_MIN_VERSION: string;

export type Manifest = {
  manifest_version: number;
  version: string;
  description: string;
  minimum_chrome_version?: string;
  background: { service_worker?: string; scripts?: string[]; type?: string };
  permissions: string[];
  optional_host_permissions?: string[];
  browser_specific_settings?: {
    gecko: {
      id: string;
      strict_min_version: string;
      data_collection_permissions: { required: string[] };
    };
  };
  [key: string]: unknown;
};

export function manifestFor(base: unknown, options: { browser: 'chrome' | 'firefox'; version: string }): Manifest;
