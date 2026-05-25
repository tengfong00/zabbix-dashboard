import { HistoryData, ZabbixItem } from "./zabbix";

// Define the scale and unit mapper
export interface MetricConfig {
  unit: string;
  scale: number;
}

export const METRIC_CONFIGS: Record<string, MetricConfig> = {
  "system.cpu.util": { unit: "%", scale: 1 },
  "net.if.in": { unit: "Mbps", scale: 8 / 1000000 },  // Converts Bytes/sec to Megabits/sec
  "net.if.out": { unit: "Mbps", scale: 8 / 1000000 }, // Converts Bytes/sec to Megabits/sec
  "icmppingsec": { unit: "ms", scale: 1000 },         // Converts seconds to milliseconds
};

export function getMetricConfig(searchKey: string): MetricConfig {
  for (const [key, config] of Object.entries(METRIC_CONFIGS)) {
    if (searchKey.includes(key)) {
      return config;
    }
  }
  return { unit: "", scale: 1 }; // Default fallback
}

export interface Timeframe {
  label: string;
  seconds: number;
  bucketSize: number;
}

export const TIMEFRAMES: Record<string, Timeframe> = {
  "5m": { label: "Last 5 Minutes", seconds: 300, bucketSize: 10 },
  "6h": { label: "Last 6 Hours", seconds: 21600, bucketSize: 300 },
  "1d": { label: "Last 24 Hours", seconds: 86400, bucketSize: 900 },
  "7d": { label: "Last 7 Days", seconds: 604800, bucketSize: 7200 },
};

export function processMetrics(
  history: HistoryData[],
  items: ZabbixItem[],
  hostMap: Record<string, string>,
  groupingRule: "individual" | "host" | "sum" | "average",
  bucketSize: number,
  scaleFactor: number // Apply dynamic scaling here
): Record<string, HistoryData[]> {
  const itemMap = new Map(items.map(i => [i.itemid, i]));
  const grouped: Record<string, HistoryData[]> = {};

  if (groupingRule === "host" || groupingRule === "individual") {
    const preBucketed: Record<string, Record<string, number[]>> = {};

    for (const data of history) {
      const item = itemMap.get(data.itemid);
      if (!item) continue;

      const hostLabel = hostMap[item.hostid] || "Unknown Host";
      const label = groupingRule === "host" ? hostLabel : `${hostLabel}: ${item.name}`;
      
      const bucket = Math.round(parseInt(data.clock) / bucketSize) * bucketSize;

      if (!preBucketed[label]) preBucketed[label] = {};
      if (!preBucketed[label][bucket]) preBucketed[label][bucket] = [];
      
      // Apply the scale factor to the raw value
      preBucketed[label][bucket].push(parseFloat(data.value) * scaleFactor);
    }

    for (const [label, buckets] of Object.entries(preBucketed)) {
      grouped[label] = Object.entries(buckets).map(([clock, vals]) => ({
        itemid: "bucketed",
        clock,
        value: (vals.reduce((sum, v) => sum + v, 0) / vals.length).toString(),
      }));
    }
  } else {
    const timeBuckets: Record<string, number[]> = {};
    for (const data of history) {
      const bucket = Math.round(parseInt(data.clock) / bucketSize) * bucketSize;
      if (!timeBuckets[bucket]) timeBuckets[bucket] = [];
      
      // Apply the scale factor to the raw value
      timeBuckets[bucket].push(parseFloat(data.value) * scaleFactor);
    }

    const mergedData: HistoryData[] = [];
    for (const [clock, values] of Object.entries(timeBuckets)) {
      if (values.length === 0) continue;
      const finalValue =
        groupingRule === "sum"
          ? values.reduce((sum, v) => sum + v, 0)
          : values.reduce((sum, v) => sum + v, 0) / values.length;

      mergedData.push({
        itemid: "merged",
        clock,
        value: finalValue.toString(),
      });
    }
    grouped[groupingRule === "sum" ? "Aggregated Sum" : "Aggregated Average"] = mergedData;
  }

  return grouped;
}

function formatLabelTime(clockSeconds: number, totalSeconds: number): string {
  const date = new Date(clockSeconds * 1000);
  if (totalSeconds <= 1800) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } else if (totalSeconds <= 86400) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } else {
    return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:00`;
  }
}

// Compact geometry calibrated for 20px font size inside Raycast detail pane
export function generateSVGChart(
  groupedData: Record<string, HistoryData[]>,
  timeframeSeconds: number,
  unit: string,
  width = 800,  // Compact width
  height = 330  // Compact height (prevents window scrolling)
): string {
  // Asymmetric margins adjusted to maximize line space in a 360px height limit
  const paddingLeft = 140;   
  const paddingRight = 40;
  const paddingTop = 45;
  const paddingBottom = 65;  

  const chartWidth = width - paddingLeft - paddingRight;   // 620px grid width
  const chartHeight = height - paddingTop - paddingBottom; // 250px grid height

  const allValues = Object.values(groupedData).flat();
  if (allValues.length === 0) return "";

  const minTime = Math.min(...allValues.map(d => parseInt(d.clock)));
  const maxTime = Math.max(...allValues.map(d => parseInt(d.clock)));
  const maxVal = Math.max(...allValues.map(d => parseFloat(d.value))) || 1;
  const minVal = Math.min(...allValues.map(d => parseFloat(d.value))) || 0;

  const timeRange = maxTime - minTime || 1;
  const valRange = maxVal - minVal || 1;

  const lines: string[] = [];
  const colors = ["#FF5733", "#33FF57", "#3357FF", "#F1C40F", "#9B59B6"];
  let colorIndex = 0;

  for (const [groupName, dataPoints] of Object.entries(groupedData)) {
    if (dataPoints.length === 0) continue;

    const sortedPoints = [...dataPoints].sort((a, b) => parseInt(a.clock) - parseInt(b.clock));
    const points = sortedPoints.map(d => {
      const x = paddingLeft + ((parseInt(d.clock) - minTime) / timeRange) * chartWidth;
      const y = paddingTop + chartHeight - ((parseFloat(d.value) - minVal) / valRange) * chartHeight;
      return { x, y };
    });

    const pathData = points.reduce(
      (acc, p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `${acc} L ${p.x} ${p.y}`),
      ""
    );

    const color = colors[colorIndex % colors.length];
    colorIndex++;

    // Stack legends with a tight 30px line height (optimal spacing for 20px text)
    lines.push(`
      <path d="${pathData}" fill="none" stroke="${color}" stroke-width="2.5" />
      <text x="${paddingLeft + 15}" y="${paddingTop + colorIndex * 30}" fill="${color}" font-size="20" font-family="sans-serif" font-weight="bold">
        ● ${groupName} (Last: ${parseFloat(dataPoints[dataPoints.length - 1].value).toFixed(1)}${unit})
      </text>
    `);
  }

  const minTimeLabel = formatLabelTime(minTime, timeframeSeconds);
  const maxTimeLabel = formatLabelTime(maxTime, timeframeSeconds);
  const precision = unit === "ms" ? 2 : 1;

  const svg = `
    <!-- Removed background-color style to allow transparency -->
    <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" style="background: transparent;">
      <!-- Grid Borders - Updated stroke to a neutral gray for dark/light mode compatibility -->
      <line x1="${paddingLeft}" y1="${paddingTop}" x2="${paddingLeft}" y2="${height - paddingBottom}" stroke="#888888" stroke-opacity="0.5" stroke-width="2" />
      <line x1="${paddingLeft}" y1="${height - paddingBottom}" x2="${width - paddingRight}" y2="${height - paddingBottom}" stroke="#888888" stroke-opacity="0.5" stroke-width="2" />
      
      <!-- Max / Min Y Labels - Changed text color to #888888 for high contrast on light & dark themes -->
      <text x="${paddingLeft - 15}" y="${paddingTop + 6}" fill="#888888" font-size="20" text-anchor="end" font-family="sans-serif" font-weight="bold">
        ${maxVal.toFixed(precision)} ${unit}
      </text>
      <text x="${paddingLeft - 15}" y="${height - paddingBottom + 6}" fill="#888888" font-size="20" text-anchor="end" font-family="sans-serif" font-weight="bold">
        ${minVal.toFixed(precision)} ${unit}
      </text>
      
      <!-- X Axis Labels - Changed text color to #888888 -->
      <text x="${paddingLeft}" y="${height - paddingBottom + 28}" fill="#888888" font-size="20" text-anchor="start" font-family="sans-serif" font-weight="bold">
        ${minTimeLabel}
      </text>
      <text x="${width - paddingRight}" y="${height - paddingBottom + 28}" fill="#888888" font-size="20" text-anchor="end" font-family="sans-serif" font-weight="bold">
        ${maxTimeLabel}
      </text>

      <!-- Graph Lines & Legends -->
      ${lines.join("\n")}
    </svg>
  `;

  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

// Helper to generate a detailed history data log table under the graph
export function generateHistoryTable(
  groupedData: Record<string, HistoryData[]>,
  unit: string
): string {
  // Extract all timestamps and sort descending (newest point at the top)
  const allClocks = Array.from(
    new Set(Object.values(groupedData).flat().map(d => parseInt(d.clock)))
  ).sort((a, b) => b - a);

  if (allClocks.length === 0) return "";

  const hosts = Object.keys(groupedData);

  let table = `### History Log (${unit || "Raw Value"})\n\n`;
  table += `| Time | ${hosts.join(" | ")} |\n`;
  table += `| :--- | ${hosts.map(() => "---:").join(" | ")} |\n`; // Align metric numbers right

  // Display the latest 15 points to keep the table readable
  const displayClocks = allClocks.slice(0, 15);

  for (const clock of displayClocks) {
    const timeStr = new Date(clock * 1000).toLocaleTimeString([], { 
      hour: "2-digit", 
      minute: "2-digit", 
      second: "2-digit" 
    });
    
    const rowValues = hosts.map(host => {
      const match = groupedData[host].find(d => parseInt(d.clock) === clock);
      return match ? `${parseFloat(match.value).toFixed(2)}` : "-";
    });
    
    table += `| ${timeStr} | ${rowValues.join(" | ")} |\n`;
  }

  return table;
}