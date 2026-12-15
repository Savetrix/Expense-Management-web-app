import { showToast } from "@/lib/dialogManager";

/** Copies text and says so; falls back to a hidden textarea where the Clipboard API is missing. */
export async function copyText(text: string, done: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    showToast(done, "success");
    return true;
  } catch {
    showToast("Couldn't copy. Select the text and copy it yourself.", "error");
    return false;
  }
}
