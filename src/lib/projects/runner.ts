import { config } from "@/lib/config";
import { signTicket, type ProjectFiles } from "../../../services/project-runner/protocol.mjs";
export type ProjectEnvironment = "preview" | "published";
export type Deployment = { projectId: string; environment: ProjectEnvironment; revision: number; hash: string; enabled: boolean; pending?: boolean; updatedAt: string; buildLog?: string };
export class RunnerUnavailable extends Error {}
export async function projectOrigin(id: string, environment: ProjectEnvironment) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid project ID");
  if(config.projectRoutingMode()==="ports") {
    const host=config.projectPublicHost();
    if(!host||!/^[a-z0-9.-]+$/i.test(host))throw new RunnerUnavailable("Configure PROJECT_PUBLIC_HOST for IP/HTTP project hosting.");
    const route=await runnerJson<{port:number}>(`/v1/route/${id}/${environment}`);
    const origin=`${config.projectAppScheme()}://${host}:${route.port}`;
    if(new URL(origin).origin===new URL(config.appUrl()).origin)throw new RunnerUnavailable("Project ports must differ from the platform port.");
    return origin;
  }
  const domain = config.projectAppDomain();
  if (!domain || !/^[a-z0-9.-]+(?::\d+)?$/i.test(domain)) throw new RunnerUnavailable("Configure PROJECT_APP_DOMAIN to enable isolated project hosting.");
  const origin = `${config.projectAppScheme()}://${environment === "preview" ? "preview" : "p"}-${id.replaceAll("-", "")}.${domain}`;
  if (new URL(origin).origin === new URL(config.appUrl()).origin) throw new RunnerUnavailable("Project applications must use a separate origin from the platform.");
  return origin;
}
export async function projectOwnerUrl(id: string, environment: ProjectEnvironment) {
  return `${await projectOrigin(id, environment)}/?__project_ticket=${encodeURIComponent(signTicket(id, environment, config.projectPreviewSecret()))}`;
}
export async function runnerRequest(route: string, init: RequestInit = {}, timeout = 240000) {
  const base = config.projectRunnerUrl(), token = config.projectRunnerToken();
  if (!base || !token) throw new RunnerUnavailable("Project hosting is not configured. Configure the isolated project runner and gateway.");
  try {
    return await fetch(new URL(route, base), { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(timeout) });
  } catch { throw new RunnerUnavailable("The isolated project runner is unavailable. Check the project-runner service."); }
}
export async function runnerJson<T>(route: string, input?: unknown) {
  const response = await runnerRequest(route, input === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Project operation failed");
  return result as T;
}
export async function deployProject(id: string, environment: ProjectEnvironment, revision: number, files: ProjectFiles) {
  await projectOrigin(id, environment);
  return runnerJson<Deployment>(`/v1/deploy/${id}/${environment}`, { revision, files });
}
export function stopProject(id: string, environment: ProjectEnvironment) { return runnerJson<{ ok: boolean }>(`/v1/stop/${id}/${environment}`, {}); }

export function activateProject(id: string, environment: ProjectEnvironment) { return runnerJson<Deployment>(`/v1/activate/${id}/${environment}`, {}); }
export function abortProject(id: string, environment: ProjectEnvironment) { return runnerJson<{ok:boolean}>(`/v1/abort/${id}/${environment}`, {}); }

export function finalizeProject(id: string, environment: ProjectEnvironment) { return runnerJson<Deployment>(`/v1/finalize/${id}/${environment}`, {}); }
