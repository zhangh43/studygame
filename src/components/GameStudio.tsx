"use client";

import { ProjectSource } from "@/components/ProjectSource";
import { ProjectFrame } from "@/components/ProjectFrame";
import { FormEvent, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { GenerationClient } from "@/lib/generation-client";
import type { StudioGame, StudioMessage } from "@/lib/generation-types";
import { useI18n } from "@/components/I18nProvider";
import { translateApiError, type MessageKey } from "@/lib/i18n";

export type { StudioMessage } from "@/lib/generation-types";
type Props = { kind?: "game" | "project"; game: StudioGame; initialMessages: StudioMessage[] };

export function GameStudio(props: Props) { return <Studio key={props.game.id} {...props} />; }

function Studio({ game: initialGame, initialMessages, kind = "game" }: Props) {
  const project = kind === "project";
  const { locale, t } = useI18n();
  const [client] = useState(() => new GenerationClient(initialGame, initialMessages));
  const view = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  const { game, messages, busy } = view;
  const [message, setMessage] = useState("");
  const [showSource,setShowSource]=useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publicationError, setError] = useState("");
  const previewUrl = useMemo(() => `/api/games/${game.id}/preview?revision=${game.draftRevision}&refresh=${view.previewVersion}`, [game.id, game.draftRevision, view.previewVersion]);
  useEffect(() => client.start(), [client]);

  function localizeActivity(activity: string) {
    const keys: Record<string, MessageKey> = {
      "Building and checking the application": project ? "project.building" : "studio.activity.building",
      "Designing the next change": "studio.activity.designing",
      "Waiting for an available coding slot": "studio.activity.waiting",
      "Codex is working": "studio.activity.working",
      "Repairing validation problems": "studio.activity.repairing",
      "Starting generation": "studio.starting",
      "Writing application files": "studio.writingFiles",
      "Validating and starting preview": "studio.validatingPreview",
      "Saving application changes": "studio.savingChanges",
    };
    return keys[activity] ? t(keys[activity]) : activity;
  }
  const status = view.phase === "checking" ? t("studio.checkingJob") : view.progress ? localizeActivity(view.progress) : t("studio.working");
  const notice = view.phase === "auth" ? t("studio.sessionRequired") : view.phase === "unconfirmed" ? t("studio.requestUnconfirmed") : view.phase === "reconnecting" ? t("studio.connectionRecovering") : view.background && busy ? t("studio.backgroundRunning") : "";
  const generationError = view.failedJobId
    ? t("studio.confirmedFailure", { reference: view.error?.match(/Reference: (.+)$/)?.[1] ?? view.failedJobId })
    : view.error ? translateApiError(locale, view.error, t("studio.startError")) : "";
  const error = publicationError || generationError;

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy || publishing) return;
    setMessage("");setError("");
    if (!await client.send(text)) setMessage(current => current || text);
  }

  async function changePublication(publish: boolean) {
    if (busy || publishing) return;
    setPublishing(true);
    setError("");
    try {
      const response = await fetch(`/api/games/${game.id}/publish`, { method: publish ? "POST" : "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(translateApiError(locale, result.error, t("studio.publishError")));
      client.updatePublication(publish);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("studio.publishError"));
    } finally { setPublishing(false); }
  }

  return (
    <div className={`studio-grid ${project ? "project-theme" : ""}`}>
      <section className="chat-panel">
        <div className="message-list" aria-live="polite">
          {messages.length === 0 && (
            <div className="chat-intro"><span>✦</span><h2>{t(project ? "project.introTitle" : "studio.introTitle")}</h2><p>{t(project ? "project.introText" : "studio.introText")}</p></div>
          )}
          {messages.map((item) => <div className={`message ${item.role}`} key={item.id}><span>{item.role === "user" ? t("studio.you") : "Forge"}</span><p>{item.content}</p></div>)}
          {busy && <div className="activity"><i /><span>{status || t("studio.working")}</span></div>}
          {notice && <div className="generation-notice" role="status"><p>{notice}</p><button className="secondary-button" type="button" onClick={client.retry}>{t("studio.retryStatus")}</button>{view.phase === "auth" && <a href="/login">{t("auth.signIn")}</a>}</div>}
          {view.phase === "succeeded" && <p className="generation-complete" role="status">{t(project ? "project.updated" : "studio.updated")}</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
        </div>
        <form className="composer" onSubmit={sendMessage}>
          <textarea value={message} onChange={(event) => setMessage(event.target.value)} placeholder={t(project ? "project.prompt" : "studio.prompt")} maxLength={12000} disabled={busy || publishing} />
          <button className="send-button" disabled={busy || publishing || !message.trim()} aria-label={t("studio.send")}>↑</button>
        </form>
      </section>
      <section className="preview-panel">
        <div className="preview-toolbar">
          <div><strong>{t("studio.liveDraft")}</strong><span>{t("studio.revision", { revision: game.draftRevision })}</span></div>
          <div className="preview-actions">
            {project&&<><button className="secondary-button" onClick={()=>setShowSource(value=>!value)}>{t(showSource?"project.preview":"project.source")}</button><a className="secondary-button" href={previewUrl} target="_blank" rel="noopener noreferrer">{t("project.openPreview")}</a></>}
            {game.status === "published" && <a className="secondary-button" href={project?`/api/projects/${game.id}/open`:`/play/${game.publicSlug}`} target="_blank">{t("studio.openPublished")}</a>}
            {game.status === "published" && game.publishedRevision !== game.draftRevision && <button className="primary-button" disabled={busy || publishing} onClick={() => changePublication(true)}>{t("studio.publishUpdates")}</button>}
            <button className={game.status === "published" ? "secondary-button" : "primary-button"} disabled={busy || publishing} onClick={() => changePublication(game.status !== "published")}>{t(game.status === "published" ? "common.unpublish" : "common.publish")}</button>
          </div>
        </div>
        {project && busy && <p className="preview-generation-note" role="status">{t("project.previewWhileGenerating")}</p>}
        <div className="browser-frame">
          <div className="browser-bar"><i /><i /><i /><span>/draft/{game.id.slice(0, 8)}</span></div>
          {project&&showSource?<ProjectSource key={`${game.id}:${game.draftRevision}`} projectId={game.id}/>:project ? <ProjectFrame key={previewUrl} projectId={game.id} title={game.title} src={previewUrl} /> : <iframe key={previewUrl} title={`${game.title} preview`} src={previewUrl} sandbox="allow-scripts" />}
        </div>
      </section>
    </div>
  );
}
