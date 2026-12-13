import { useRef, useState } from "react";
import { attachFiles, type Attachment } from "@/lib/attachments";
import { errorText } from "@/lib/error-text.mts";

export function useMatildaImages() {
  const [images, setImages] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState("");
  const [reading, setReading] = useState(false);
  const pending = useRef(false);

  async function add(files: File[]) {
    if (!files.length) return;
    if (pending.current) return setNotice("Wait for the current images to finish loading.");
    if (files.some(file => !file.type.startsWith("image/"))) return setNotice("Choose image files for Matilda.");
    pending.current = true;
    setReading(true);
    setNotice("");
    try {
      const { added, problems } = await attachFiles(images, files);
      setImages(current => [...current, ...added.filter(file => file.type === "image")]);
      setNotice(problems.join("\n"));
    } catch (cause) {
      setNotice(errorText(cause));
    } finally {
      pending.current = false;
      setReading(false);
    }
  }

  return { images, setImages, add, reading, notice, setNotice, pending };
}
