import { useState, useEffect, useMemo } from "react";
import { Form, ActionPanel, Action, showToast, Toast, List, Icon, Detail, useNavigation } from "@raycast/api";
import { getCredentials, saveCredentials, clearCredentials, ZabbixCredentials } from "./utils/storage";
import { getHosts, getItems, getHistory, ZabbixHost } from "./utils/zabbix";
import { generateSVGChart, processMetrics, TIMEFRAMES, Timeframe, getMetricConfig, generateHistoryTable } from "./utils/chart";

export default function Command() {
  const [credentials, setCredentials] = useState<ZabbixCredentials | null>(null);
  const [isCheckingConfig, setIsCheckingConfig] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  
  const [hosts, setHosts] = useState<ZabbixHost[]>([]);
  const [selectedTag, setSelectedTag] = useState<string>("all");
  const [selectedHostIds, setSelectedHostIds] = useState<Set<string>>(new Set());

  // Check login config on mount
  useEffect(() => {
    async function checkConfig() {
      const saved = await getCredentials();
      setCredentials(saved);
      setIsCheckingConfig(false);
    }
    checkConfig();
  }, []);

  // Fetch inventory once configured
  useEffect(() => {
    if (!credentials) return;

    async function loadHosts() {
      setIsLoading(true);
      try {
        const fetched = await getHosts(credentials!);
        setHosts(fetched);
      } catch (error) {
        showToast({
          style: Toast.Style.Failure,
          title: "Failed to fetch hosts",
          message: String(error),
        });
      } finally {
        setIsLoading(false);
      }
    }
    loadHosts();
  }, [credentials]);

  // Handle Disconnect (clears storage and resets states)
  async function handleDisconnect() {
    setIsLoading(true);
    try {
      await clearCredentials();
      setCredentials(null);
      setHosts([]);
      setSelectedHostIds(new Set());
      await showToast({ style: Toast.Style.Success, title: "Disconnected from Zabbix" });
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: "Failed to disconnect", message: String(error) });
    } finally {
      setIsLoading(false);
    }
  }

  // Extract tags
  const uniqueTags = useMemo(() => {
    const tagsSet = new Set<string>();
    for (const host of hosts) {
      if (host.tags) {
        for (const t of host.tags) {
          const tagString = t.value ? `${t.tag}: ${t.value}` : t.tag;
          tagsSet.add(tagString);
        }
      }
    }
    return Array.from(tagsSet).sort();
  }, [hosts]);

  // Filter list
  const filteredHosts = useMemo(() => {
    if (selectedTag === "all") return hosts;
    return hosts.filter(host => {
      if (!host.tags) return false;
      return host.tags.some(t => {
        const tagString = t.value ? `${t.tag}: ${t.value}` : t.tag;
        return tagString === selectedTag;
      });
    });
  }, [hosts, selectedTag]);

  function toggleHostSelection(hostId: string) {
    const updated = new Set(selectedHostIds);
    if (updated.has(hostId)) {
      updated.delete(hostId);
    } else {
      updated.add(hostId);
    }
    setSelectedHostIds(updated);
  }

  if (isCheckingConfig) {
    return <List isLoading={true} />;
  }

  if (!credentials) {
    return <LoginForm onConnected={(creds) => setCredentials(creds)} />;
  }

  return (
    <List
      isLoading={isLoading}
      searchBarPlaceholder="Search host name..."
      searchBarAccessory={
        <List.Dropdown
          tooltip="Filter inventory by Tag"
          onChange={setSelectedTag}
          value={selectedTag}
        >
          <List.Dropdown.Item title="All Hosts (No Filter)" value="all" />
          {uniqueTags.map(tag => (
            <List.Dropdown.Item key={tag} title={tag} value={tag} />
          ))}
        </List.Dropdown>
      }
    >
      <List.Section title={`Inventory (${filteredHosts.length} hosts)`}>
        {filteredHosts.map(host => {
          const isSelected = selectedHostIds.has(host.hostid);
          return (
            <List.Item
              key={host.hostid}
              title={host.name}
              icon={isSelected ? Icon.CheckCircle : Icon.Circle}
              subtitle={host.tags?.map(t => t.value ? `${t.tag}:${t.value}` : t.tag).join(", ")}
              actions={
                <ActionPanel>
                  <ActionPanel.Section title="View Options">
                    <Action
                      title={isSelected ? "Deselect Host" : "Select Host"}
                      icon={isSelected ? Icon.Minus : Icon.Plus}
                      onAction={() => toggleHostSelection(host.hostid)}
                    />
                    <Action.Push
                      title="View Graph (This Host Only)"
                      icon={Icon.LineChart}
                      target={
                        <GraphView 
                          credentials={credentials} 
                          hostIds={[host.hostid]} 
                          hostNames={{ [host.hostid]: host.name }} 
                          onDisconnect={handleDisconnect} // Pass disconnect callback
                        />
                      }
                    />
                    {selectedHostIds.size > 0 && (
                      <Action.Push
                        title={`View Combined Graph (${selectedHostIds.size} Selected)`}
                        icon={Icon.LineChart}
                        shortcut={{ modifiers: ["cmd"], key: "g" }}
                        target={
                          <GraphView
                            credentials={credentials}
                            hostIds={Array.from(selectedHostIds)}
                            hostNames={hosts.reduce((acc, h) => {
                              acc[h.hostid] = h.name;
                              return acc;
                            }, {} as Record<string, string>)}
                            onDisconnect={handleDisconnect} // Pass disconnect callback
                          />
                        }
                      />
                    )}
                  </ActionPanel.Section>

                  {/* Global Connection Settings Section */}
                  <ActionPanel.Section title="Connection">
                    <Action
                      title="Disconnect Zabbix Server"
                      icon={Icon.CircleX}
                      style={Action.Style.Destructive}
                      shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
                      onAction={handleDisconnect}
                    />
                  </ActionPanel.Section>
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
    </List>
  );
}

interface GraphViewProps {
  credentials: ZabbixCredentials;
  hostIds: string[];
  hostNames: Record<string, string>;
  onDisconnect: () => void; // Disconnect handler passed from parent
}

function GraphView({ credentials, hostIds, hostNames, onDisconnect }: GraphViewProps) {
  const { pop } = useNavigation(); // Hook to control screen stack pop operations
  const [isLoading, setIsLoading] = useState(true);
  const [searchKey, setSearchKey] = useState("system.cpu.util");
  const [timeframeKey, setTimeframeKey] = useState<keyof typeof TIMEFRAMES>("6h");
  const [svgUri, setSvgUri] = useState("");
  const [groupedData, setGroupedData] = useState<Record<string, any[]>>({});

  const activeTimeframe: Timeframe = TIMEFRAMES[timeframeKey];
  const metricConfig = getMetricConfig(searchKey);
  const grouping = "host";

  useEffect(() => {
    async function loadData() {
      setIsLoading(true);
      try {
        const items = await getItems(credentials, hostIds, searchKey);
        if (items.length === 0) {
          setSvgUri("");
          setGroupedData({});
          return;
        }

        const itemIds = items.map(i => i.itemid);
        const valueType = items[0].value_type;
        
        const history = await getHistory(credentials, itemIds, valueType, activeTimeframe.seconds);
        
        const grouped = processMetrics(
          history, 
          items, 
          hostNames, 
          grouping, 
          activeTimeframe.bucketSize,
          metricConfig.scale
        );
        
        setGroupedData(grouped);
        const uri = generateSVGChart(grouped, activeTimeframe.seconds, metricConfig.unit);
        setSvgUri(uri);
      } catch (error) {
        showToast({ style: Toast.Style.Failure, title: "Graph Error", message: String(error) });
      } finally {
        setIsLoading(false);
      }
    }
    loadData();
  }, [searchKey, hostIds, timeframeKey]);

  const tableMarkdown = generateHistoryTable(groupedData, metricConfig.unit);
  const markdownContent = svgUri
    ? `### Zabbix Dynamic Combined Graph\n\n![Zabbix Metric Chart](${svgUri})\n\n${tableMarkdown}`
    : `### No matching metrics found\n\nNo items matching key \`${searchKey}\` were found on the selected hosts.`;

  const zabbixWebChartUrl = credentials.url 
    ? `${credentials.url}/zabbix.php?action=charts.view&filter_hostids%5B%5D=${hostIds[0]}&filter_set=1`
    : "";

  // Trigger credentials clearing, notify parent, and pop back to first page
  async function handleDisconnectFromGraph() {
    await clearCredentials();
    onDisconnect();
    pop();
  }

  return (
    <Detail
      isLoading={isLoading}
      markdown={markdownContent}
      actions={
        <ActionPanel>
          <ActionPanel.Section title="Zabbix Operations">
            {zabbixWebChartUrl && (
              <Action.OpenInBrowser
                title="Open Interactive Chart"
                url={zabbixWebChartUrl}
                icon={Icon.Globe}
              />
            )}
          </ActionPanel.Section>

          <ActionPanel.Submenu title="Set Timeline" icon={Icon.Clock}>
            {Object.entries(TIMEFRAMES).map(([key, tf]) => (
              <Action
                key={key}
                title={tf.label}
                onAction={() => setTimeframeKey(key as keyof typeof TIMEFRAMES)}
              />
            ))}
          </ActionPanel.Submenu>

          <ActionPanel.Section title="Metric Key Preset">
            <Action title="Graph CPU Utility" icon={Icon.HardDrive} onAction={() => setSearchKey("system.cpu.util")} />
            <Action title="Graph Network Inbound" icon={Icon.Download} onAction={() => setSearchKey("net.if.in")} />
            <Action title="Graph Network Outbound" icon={Icon.Upload} onAction={() => setSearchKey("net.if.out")} />
            <Action title="Graph ICMP Response Time" icon={Icon.Globe} onAction={() => setSearchKey("icmppingsec")} />
          </ActionPanel.Section>

          {/* Disconnect Action inside Graph Screen */}
          <ActionPanel.Section title="Connection">
            <Action
              title="Disconnect Zabbix Server"
              icon={Icon.CircleX}
              style={Action.Style.Destructive}
              shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
              onAction={handleDisconnectFromGraph}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}

function LoginForm({ onConnected }: { onConnected: (creds: ZabbixCredentials) => void }) {
  const [loading, setLoading] = useState(false);

  async function handleSetupSubmit(values: { url: string; token: string }) {
    if (!values.url || !values.token) return;
    setLoading(true);
    try {
      const testCreds = { url: values.url, token: values.token };
      
      // 1. Verify credentials by making a test call
      await getHosts(testCreds);
      
      // 2. Write them to disk so they stay permanently saved
      await saveCredentials(values.url, values.token);
      
      // 3. Update active parent state
      onConnected(testCreds);
      
      await showToast({ style: Toast.Style.Success, title: "Connected", message: "Logged in successfully" });
    } catch (e) {
      showToast({ style: Toast.Style.Failure, title: "Failed to connect", message: String(e) });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Form
      isLoading={loading}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Connect" onSubmit={handleSetupSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField id="url" title="Server URL" placeholder="https://zabbix.domain.com" />
      <Form.PasswordField id="token" title="API Token" placeholder="Enter Token" />
    </Form>
  );
}