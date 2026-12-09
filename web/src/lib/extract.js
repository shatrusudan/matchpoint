// PDF/image -> structured fields via the `extractDocument` Cloud Function (Gemini).
// Returns null when no endpoint is configured, so the UI falls back to manual entry.
const URL_ = import.meta.env.VITE_EXTRACT_URL;
export const extractionAvailable = Boolean(URL_);

export async function extractDocument(file) {
  if (!URL_) return null;
  const data = await toBase64(file);
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: file.name, mimeType: file.type || 'application/pdf', data }),
  });
  if (!res.ok) throw new Error(`Extraction failed (${res.status}): ${await res.text()}`);
  return res.json();
}

const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = reject;
  r.readAsDataURL(file);
});
