import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession, isTrustedMutation } from "@/lib/auth";
import { db, queryOne, transaction } from "@/lib/db";
import { ensureWorkspace, readDraft, validateDraft, writeDraft } from "@/lib/game-files";
import { getGameHarness, getProjectHarness, type HarnessEvent } from "@/lib/harness";
import { readProjectFiles,writeProjectFiles,sourceHash,snapshotProject,type ProjectFiles } from "@/lib/projects/files";
import { prepareProjectDeployment,saveDeployment } from "@/lib/projects/deployment";
import { activateProject,finalizeProject,abortProject,projectOwnerUrl,runnerJson,RunnerUnavailable } from "@/lib/projects/runner";
import { logError, logInfo, logWarn } from "@/lib/logging";
import { redactProtectedValues } from "@/lib/secrets";
import { closedWorkshopResponse } from "@/lib/site-settings";

export const runtime = "nodejs";
export const maxDuration = 1200;

const schema = z.object({ message: z.string().trim().min(1).max(12_000), requestId:z.string().uuid().optional() });
type GameRow = { slug: string; kind: "game" | "project"; id: string; threadId: string | null; revision: number };
const encoder = new TextEncoder();

function htmlHash(html: string): string {
  return createHash("sha256").update(html).digest("hex");
}

function sse(controller: ReadableStreamDefaultController, event: HarnessEvent | { type: "error"; message: string } | { type: "revision"; revision: number } | {type:'job';jobId:string}) {
  controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  if (!isTrustedMutation(request)) return NextResponse.json({ error: "Untrusted origin" }, { status: 403 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Message is required." }, { status: 400 });
  const { id } = await context.params;
  const game = await queryOne<GameRow>(
    `SELECT id, public_slug AS slug, kind, harness_thread_id AS "threadId", draft_revision AS revision
       FROM games WHERE id = $1 AND tenant_id = $2 AND (kind = 'game' OR creator_user_id = $3)`,
    [id, session.tenantId, session.userId],
  );
  if (!game) return NextResponse.json({ error: "Game not found" }, { status: 404 });
  const closed = await closedWorkshopResponse(game.kind); if (closed) return closed;

  if (game.kind === "project") {
    try { await projectOwnerUrl(id,"preview"); await runnerJson(`/v1/status/${id}/preview`); }
    catch(error) { return NextResponse.json({error:error instanceof Error?error.message:"Project hosting is unavailable"},{status:503}); }
  }
  // A crashed generation must not keep the unique running-job lock forever.
  await db.query("UPDATE generation_jobs SET status='failed',error='Generation worker expired',finished_at=now() WHERE game_id=$1 AND status='running' AND created_at<now()-interval '60 minutes'",[id]);

  let jobId: string;
  const requestId=parsed.data.requestId??randomUUID();
  try {
    const result = await db.query<{ id: string }>(
      `INSERT INTO generation_jobs(id,tenant_id, game_id, status,progress_message,heartbeat_at)
       VALUES ($1, $2, $3, 'running','Starting generation',now()) RETURNING id`,
      [requestId,session.tenantId, id],
    );
    jobId = result.rows[0].id;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      const existing=await queryOne<{id:string;status:string}>('SELECT id,status FROM generation_jobs WHERE id=$1 AND game_id=$2 AND tenant_id=$3',[requestId,id,session.tenantId]);
      if(existing)return NextResponse.json({accepted:true,jobId:existing.id,status:existing.status},{status:202,headers:{'Cache-Control':'no-store'}});
      const active=await queryOne<{id:string}>("SELECT id FROM generation_jobs WHERE game_id=$1 AND status='running'",[id]);
      return NextResponse.json({ error: "This game already has a generation in progress.",jobId:active?.id }, { status: 409 });
    }
    logError("generation.job_create_failed", error, { traceId, gameId: id, tenantId: session.tenantId });
    throw error;
  }

  let workspace: string;
  let initialDraft: string | ProjectFiles;
  try {
    await db.query(
      "INSERT INTO messages(tenant_id, game_id, role, content) VALUES ($1, $2, 'user', $3)",
      [session.tenantId, id, parsed.data.message],
    );
    workspace = await ensureWorkspace(session.tenantId, id, game.kind);
    initialDraft = game.kind === "project" ? await readProjectFiles(session.tenantId,id) : await readDraft(session.tenantId, id);
  } catch (error) {
    logError("generation.setup_failed", error, { traceId, jobId, gameId: id, tenantId: session.tenantId });
    await db.query(
      "UPDATE generation_jobs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1",
      [jobId, `[${traceId}] Generation setup failed`],
    ).catch((databaseError) => logError("generation.job_update_failed", databaseError, { traceId, jobId }));
    return NextResponse.json({ error: `Generation setup failed. Reference: ${traceId}` }, { status: 500 });
  }
  const initialDraftHash = typeof initialDraft === "string" ? htmlHash(initialDraft) : sourceHash(initialDraft);
  let prepared = false, committed = false;
  const generationStartedAt = Date.now();
  let clientConnected = true;
  let disconnectLogged = false;
  let lastProgressWrite=0;
  const recordProgress=async(message:string,force=false)=>{
    if(!force&&Date.now()-lastProgressWrite<1000)return;
    lastProgressWrite=Date.now();
    await db.query("UPDATE generation_jobs SET progress_message=$2,heartbeat_at=now() WHERE id=$1 AND status='running'",[jobId,redactProtectedValues(message).slice(0,300)])
      .catch(error=>logWarn('generation.progress_write_failed',{traceId,jobId,error:error instanceof Error?error.name:'DatabaseError'}));
  };

  const markClientDisconnected = (reason: string, error?: unknown) => {
    clientConnected = false;
    if (disconnectLogged) return;
    disconnectLogged = true;
    const context = { traceId, jobId, gameId: id, reason };
    if (error) logError("generation.client_disconnected", error, context);
    else logWarn("generation.client_disconnected", context);
  };

  logInfo("generation.started", {
    traceId,
    jobId,
    gameId: id,
    tenantId: session.tenantId,
    resumedThread: Boolean(game.threadId),
    databasePool: { total: db.totalCount, idle: db.idleCount, waiting: db.waitingCount },
  });

  const stream = new ReadableStream({
    async start(controller) {
      let sessionId = game.threadId;
      let assistantMessage = game.kind === "project" ? "The school management application was updated successfully." : "The game was updated successfully.";
      const send = (event: HarnessEvent | { type: "error"; message: string } | { type: "revision"; revision: number } | {type:'job';jobId:string}) => {
        if (!clientConnected) return;
        try {
          sse(controller, event);
        } catch (error) {
          markClientDisconnected("stream write failed", error);
        }
      };
      const heartbeat = setInterval(() => {
        void db.query("UPDATE generation_jobs SET heartbeat_at=now() WHERE id=$1 AND status='running'",[jobId]).catch(()=>{});
        if (!clientConnected) return;
        try {
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
        } catch (error) {
          markClientDisconnected("heartbeat write failed", error);
        }
      }, 15_000);
      const requestAborted = () => markClientDisconnected("browser or proxy aborted the HTTP request");
      request.signal.addEventListener("abort", requestAborted, { once: true });
      if (request.signal.aborted) requestAborted();
      send({type:'job',jobId});
      try {
        const runHarness = async (message: string) => {
          await recordProgress(game.kind==='project'?'Waiting for an available coding slot':'Starting generation',true);
          for await (const event of (game.kind === "project" ? getProjectHarness() : getGameHarness()).run({
            workspace,
            kind: game.kind,
            projectId: id,
            tenantId: session.tenantId,
            sessionId,
            message,
            traceId,
          })) {
            if(event.type==='activity')await recordProgress(event.message);
            if(event.type==='files')await recordProgress('Writing application files');
            if (event.type === "session") {
              await recordProgress('Codex is working',true);
              sessionId = event.sessionId;
              await db.query(
                `UPDATE games SET harness_thread_id = $1
                  WHERE id = $2 AND tenant_id = $3`,
                [sessionId, id, session.tenantId],
              );
            }
            if (event.type === "assistant") {
              assistantMessage = redactProtectedValues(event.message)
                .replaceAll(workspace, "")
                .replace(/\[index\.html\]\([^)]*\)/g, "index.html");
            } else if (event.type !== "done") {
              send(
                event.type === "activity"
                  ? { ...event, message: redactProtectedValues(event.message) }
                  : event,
              );
            }
          }
        };

        await runHarness(parsed.data.message);
        let artifact: {artifactPath:string;sha256:string} | null = null;
        if (game.kind === "project") {
          for (let attempt=0;attempt<2;attempt++) {
            try {
              await recordProgress('Validating and starting preview',true);
              const files=await readProjectFiles(session.tenantId,id);
              if(sourceHash(files)===initialDraftHash) throw new Error("The coding agent completed without changing project source.");
              await prepareProjectDeployment(session.tenantId,id,"preview",game.revision+1,files); prepared=true;
              artifact=await snapshotProject(session.tenantId,id,game.slug,game.revision+1,files);
              break;
            } catch(error) {
              if(attempt===1||error instanceof RunnerUnavailable)throw error;
              send({type:"activity",message:"Repairing validation problems"});
              await recordProgress('Repairing validation problems',true);
              await runHarness(`The isolated full-stack project failed source, tests or startup validation. Fix it without changing the course-management scope.\n${error instanceof Error?error.message:"Build failed"}`);
            }
          }
        } else {
          let validation=await validateDraft(session.tenantId,id);
          if(!validation.ok){send({type:"activity",message:"Repairing validation problems"});await runHarness(`Fix index.html validation problems:\n${validation.errors.join("\n")}`);validation=await validateDraft(session.tenantId,id);}
          if(!validation.ok)throw new Error(`Validation failed: ${validation.errors.join("; ")}`);
          if(htmlHash(validation.html)===initialDraftHash)throw new Error("The coding agent completed without changing index.html.");
        }
        await recordProgress('Saving application changes',true);
        const updated=await transaction(async client=>{
          const result=await client.query<{revision:number}>(`UPDATE games SET draft_revision=draft_revision+1,updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING draft_revision AS revision`,[id,session.tenantId]);
          if(artifact)await client.query(`INSERT INTO game_versions(tenant_id,game_id,revision,artifact_path,sha256) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(game_id,revision) DO UPDATE SET artifact_path=EXCLUDED.artifact_path,sha256=EXCLUDED.sha256`,[session.tenantId,id,result.rows[0].revision,artifact.artifactPath,artifact.sha256]);
          await client.query("INSERT INTO messages(tenant_id,game_id,role,content) VALUES ($1,$2,'assistant',$3)",[session.tenantId,id,assistantMessage]);
          await client.query("UPDATE generation_jobs SET status='succeeded',progress_message='Completed',heartbeat_at=now(),finished_at=now() WHERE id=$1",[jobId]);
          if(prepared)await activateProject(id,"preview");
          return result;
        });
        committed=true;
        if(prepared) {
          try { const deployment=await finalizeProject(id,"preview");await saveDeployment(id,"preview",updated.rows[0].revision,deployment.hash,"ready"); }
          catch(error){logError("generation.preview_activation_pending",error,{traceId,gameId:id});}
        }
        logInfo("generation.succeeded", {
          traceId,
          jobId,
          gameId: id,
          revision: updated.rows[0].revision,
          durationMs: Date.now() - generationStartedAt,
          clientConnected,
        });
        send({ type: "assistant", message: assistantMessage });
        send({ type: "revision", revision: updated.rows[0].revision });
        send({ type: "done" });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Generation failed";
        logError("generation.failed", error, {
          traceId,
          jobId,
          gameId: id,
          tenantId: session.tenantId,
          sessionId,
          durationMs: Date.now() - generationStartedAt,
          clientConnected,
          assistantMessage: assistantMessage.slice(0, 4_000),
        });
        if(prepared&&!committed)await abortProject(id,"preview").catch(error=>logError("generation.preview_abort_failed",error,{traceId,gameId:id}));
        await (typeof initialDraft === "string" ? writeDraft(session.tenantId,id,initialDraft) : writeProjectFiles(session.tenantId,id,initialDraft)).catch((restoreError) => {
          logError("generation.draft_restore_failed", restoreError, { traceId, jobId, gameId: id });
        });
        await db.query(
          "UPDATE generation_jobs SET status = 'failed', error = $2,progress_message='Failed',heartbeat_at=now(), finished_at = now() WHERE id = $1",
          [jobId, `[${traceId}] ${message}`.slice(0, 2_000)],
        ).catch((databaseError) => logError("generation.job_update_failed", databaseError, { traceId, jobId }));
        const publicMessage = message.startsWith("Validation failed:")
          ? message
          : `The coding agent could not complete this request. Reference: ${traceId}`;
        send({ type: "error", message: publicMessage });
      } finally {
        clearInterval(heartbeat);
        request.signal.removeEventListener("abort", requestAborted);
        if (clientConnected) {
          try {
            controller.close();
          } catch (error) {
            markClientDisconnected("stream close failed", error);
          }
        }
      }
    },
    cancel(reason) {
      markClientDisconnected("response stream cancelled", reason);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Content-Encoding": "identity",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Request-ID": traceId,
      "X-Generation-Job-ID":jobId,
    },
  });
}
