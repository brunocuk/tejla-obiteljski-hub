import { exportFamilyData } from "./export.functions";

/** Pokrece izvoz i sprema ga kao JSON datoteku u Preuzimanja. */
export async function downloadFamilyExport(): Promise<void> {
  const data = await exportFamilyData({ data: undefined });
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `tejla-izvoz-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
