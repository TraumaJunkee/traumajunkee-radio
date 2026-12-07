/**
 * Serializes like Python's json.dumps(value, ensure_ascii=False, sort_keys=True): keys sorted,
 * ", " and ": " separators, non-ASCII text left as is. The agent contract promises this layout.
 */
export function pythonJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(pythonJson).join(", ")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}: ${pythonJson(record[key])}`).join(", ")}}`;
}
