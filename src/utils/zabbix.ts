import fetch from "cross-fetch";
import { ZabbixCredentials } from "./storage";

export interface ZabbixItem {
  itemid: string;
  name: string;
  key_: string;
  lastvalue: string;
  value_type: string;
  hostid: string;
}

export interface HistoryData {
  itemid: string;
  clock: string;
  value: string;
}

// Add selectTags parameter to host.get
export interface ZabbixHost {
  hostid: string;
  name: string;
  tags?: { tag: string; value: string }[];
}

async function zabbixRequest(credentials: ZabbixCredentials, method: string, params: object) {
  const endpoint = `${credentials.url}/api_jsonrpc.php`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      auth: credentials.token,
      id: 1,
    }),
  });

  const json = (await response.json()) as any;
  if (json.error) {
    throw new Error(json.error.data || json.error.message);
  }
  return json.result;
}

export async function getHosts(credentials: ZabbixCredentials): Promise<ZabbixHost[]> {
  return zabbixRequest(credentials, "host.get", {
    output: ["hostid", "name"],
    selectTags: "extend", // Retrieve tags configured on hosts
    monitored_hosts: true,
  });
}

export async function getItems(credentials: ZabbixCredentials, hostIds: string[], searchKey?: string): Promise<ZabbixItem[]> {
  return zabbixRequest(credentials, "item.get", {
    output: ["itemid", "name", "key_", "lastvalue", "value_type", "hostid"],
    hostids: hostIds,
    search: searchKey ? { key_: searchKey } : undefined,
    filter: { value_type: ["0", "3"] },
  });
}

export async function getHistory(
  credentials: ZabbixCredentials,
  itemIds: string[],
  valueType: string,
  timeFromSeconds: number, // Dynamic start timestamp
  limit = 2000 // Set limit to manage payload size for large timelines
): Promise<HistoryData[]> {
  const timeFrom = Math.floor(Date.now() / 1000) - timeFromSeconds;

  return zabbixRequest(credentials, "history.get", {
    history: parseInt(valueType),
    itemids: itemIds,
    time_from: timeFrom,
    sortfield: "clock",
    sortorder: "ASC",
    limit,
  });
}