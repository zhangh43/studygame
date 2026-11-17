"use client";
import { useEffect, useRef } from "react";

const actions = new Set(["me", "setup", "login", "logout", "users", "createUser", "list", "save", "submitLesson", "completeFollowUp", "photos", "moderatePhoto"]);
export function ProjectFrame({ projectId, src, title }: { projectId: string; src: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    let active = true;
    async function handle(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || !event.data || event.data.channel !== "school-project-request") return;
      const { id, operation, input } = event.data;
      if (typeof id !== "string" || id.length > 100 || ![...actions, "uploadPhotos", "photo"].includes(operation)) return;
      const source = event.source as Window;
      let response: Response | undefined;
      try {
        if (operation === "uploadPhotos") {
          if (!Array.isArray(input?.files) || input.files.length < 1 || input.files.length > 12 || input.files.some((file: unknown) => !(file instanceof File) || file.size > 8 * 1024 * 1024)) throw new Error("Select 1–12 photos, up to 8 MB each.");
          const form = new FormData();
          form.set("metadata", JSON.stringify(input.metadata));
          for (const file of input.files) form.append("photos", file);
          response = await fetch(`/api/projects/${projectId}/photos`, { method: "POST", body: form });
        } else if (operation === "photo") {
          if (typeof input !== "string" || !/^[0-9a-f-]{36}$/i.test(input)) throw new Error("Invalid photo identifier.");
          response = await fetch(`/api/projects/${projectId}/photos/${input}`, { cache: "no-store" });
        } else {
          response = await fetch(`/api/projects/${projectId}/runtime`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
        }
        let result: unknown;
        if (operation === "photo" && response.ok) {
          const blob = await response.blob();
          result = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error("Could not load photo.")); reader.readAsDataURL(blob); });
        } else {
          result = await response.json();
          if (!response.ok) throw new Error((result as { error?: string }).error || "Could not access school data.");
        }
        if (active && source === frame.current?.contentWindow) source.postMessage({ channel: "school-project-response", id, result }, "*");
      } catch (error) {
        if (active && source === frame.current?.contentWindow) source.postMessage({ channel: "school-project-response", id, status: response?.status, error: error instanceof Error ? error.message : "Could not access school data." }, "*");
      }
    }
    window.addEventListener("message", handle);
    return () => { active = false; window.removeEventListener("message", handle); };
  }, [projectId, src]);
  return <iframe ref={frame} src={src} title={title} sandbox="allow-scripts allow-downloads" />;
}
