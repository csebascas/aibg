// Minimal CSV parser. Runs entirely client-side -- the file this reads is
// never sent to any server (see ClientCorrelation.tsx).

export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n").filter((l) => l.length > 0);
  // Comma- or tab-separated: pick whichever the header line uses more.
  const first = lines[0] ?? "";
  const delim = first.split("\t").length > first.split(",").length ? "\t" : ",";
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let cur = "", inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQuotes) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') inQuotes = false;
        else cur += c;
      } else if (c === '"') inQuotes = true;
      else if (c === delim) { cells.push(cur); cur = ""; }
      else cur += c;
    }
    cells.push(cur);
    return cells.map((c) => c.trim());
  };
  if (lines.length === 0) return { headers: [], rows: [] };
  return { headers: parseLine(lines[0]), rows: lines.slice(1).map(parseLine) };
}
