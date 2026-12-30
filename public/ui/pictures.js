/* Getting pictures ready to send.
 *
 * Every photo is redrawn before it leaves the device: that makes it small
 * enough to send, and drops hidden details such as where it was taken. */

const SIZES = [1600, 1200, 900, 640];
const MAX_BYTES = 700_000;
export const MAX_PICTURES = 4;

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

function draw(bitmap, size) {
  const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  // JPEG has no see-through parts; without this they turn black.
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
}

/** A file as a small picture, ready to send. */
export async function preparePicture(file) {
  // Redrawing would stop a GIF from moving.
  if (file.type === "image/gif" && file.size <= MAX_BYTES) return toDataUrl(file);
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error(`Can't open ${file.name || "this picture"}. Try a PNG or JPEG.`);
  try {
    for (const size of SIZES) {
      const blob = await draw(bitmap, size);
      if (blob && blob.size <= MAX_BYTES) return await toDataUrl(blob);
    }
  } finally {
    bitmap.close();
  }
  throw new Error(`${file.name || "This picture"} is too big to send.`);
}

export const picturesIn = (transfer) => [...(transfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
