import { createElement } from "../../lib/documentAccess";

// Re-encode locally: no filename, camera metadata or full-resolution original travels.
export async function questionImage(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 20 * 1024 * 1024) throw new Error("image format or size");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = createElement("canvas");
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [.9, .75, .6]) {
      const data = canvas.toDataURL("image/jpeg", quality);
      if (data.startsWith("data:image/jpeg;base64,") && data.length <= 2_800_000) return data.slice(data.indexOf(",") + 1);
    }
    throw new Error("image too large");
  } finally { bitmap.close(); }
}
