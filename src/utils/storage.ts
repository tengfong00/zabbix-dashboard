import { LocalStorage } from "@raycast/api";

const URL_KEY = "zabbix_url";
const TOKEN_KEY = "zabbix_token";

export interface ZabbixCredentials {
  url: string;
  token: string;
}

export async function getCredentials(): Promise<ZabbixCredentials | null> {
  const url = await LocalStorage.getItem<string>(URL_KEY);
  const token = await LocalStorage.getItem<string>(TOKEN_KEY);

  if (!url || !token) {
    return null;
  }

  return { url, token };
}

export async function saveCredentials(url: string, token: string): Promise<void> {
  // Clean trailing slashes from the URL
  const cleanUrl = url.trim().endsWith("/") ? url.trim().slice(0, -1) : url.trim();
  await LocalStorage.setItem(URL_KEY, cleanUrl);
  await LocalStorage.setItem(TOKEN_KEY, token.trim());
}

export async function clearCredentials(): Promise<void> {
  await LocalStorage.removeItem(URL_KEY);
  await LocalStorage.removeItem(TOKEN_KEY);
}