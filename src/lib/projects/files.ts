import { mkdir, readdir, readFile, writeFile, lstat, rm, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { config } from "@/lib/config";
import { workspacePath } from "@/lib/workspace";
import { PROJECT_POLICY } from "@/lib/harness/project-prompt";
import { configuredProtectedValues } from "@/lib/secrets";
import { safeFile, validateFiles, sourceHash, type ProjectFiles } from "../../../services/project-runner/protocol.mjs";
export { sourceHash, type ProjectFiles };
const sourceDirectories = ["frontend", "backend", "migrations", "tests"];
const markerName = ".isolated-project.json";
async function template(directory: string): Promise<ProjectFiles> {
  const files: ProjectFiles = {};
  async function walk(current: string, prefix = "") {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(current, entry.name), name + "/");
      else if (entry.isFile() && !name.endsWith(".d.mts")) files[name] = await readFile(path.join(current, entry.name), "utf8");
    }
  }
  await walk(path.join(process.cwd(), "templates", directory)); return files;
}
export async function legacyProjectFiles(html: string): Promise<ProjectFiles> {
  const files = { ...await template("project"), ...await template("project-legacy") };
  files["frontend/index.html"] = html.replace(/<head\b[^>]*>/i, match => match + '<script src="/legacy-sdk.js"></script>');
  files["backend/server.mjs"] = files["backend/server.mjs"]
    .replace("import http from 'node:http';", "import http from 'node:http';\nimport { legacyApi } from './legacy-api.mjs';")
    .replace("    // Build this project's OWN", "    if (await legacyApi(request,response,url)) return;\n    // Build this project's OWN");
  files["package.json"] = JSON.stringify({ ...JSON.parse(files["package.json"]), dependencies: { zod: "4.6.7" } }, null, 2);
  return validateFiles(files);
}
export async function ensureProjectWorkspace(tenantId: string, id: string) {
  const workspace = workspacePath(tenantId, id);
  await mkdir(workspace, { recursive: true });
  const existing = await lstat(path.join(workspace, "package.json")).catch(() => null);
  if (!existing) {
    const legacy = await readFile(path.join(workspace, "index.html"), "utf8").catch(() => null);
    const files = legacy ? await legacyProjectFiles(legacy) : await template("project");
    await writeProjectFiles(tenantId, id, files);
    await writeFile(path.join(workspace, markerName), JSON.stringify({ version: 2, legacy: Boolean(legacy) }));
  }
  await writeFile(path.join(workspace, "AGENTS.md"), `# Isolated course management SaaS\n\n${PROJECT_POLICY}\n`);
  return workspace;
}
export async function readProjectFiles(tenantId: string, id: string): Promise<ProjectFiles> {
  const workspace = workspacePath(tenantId, id), files: ProjectFiles = {};
  async function walk(current: string, prefix: string) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Symlinks are not allowed: ${name}`);
      if (entry.isDirectory()) await walk(path.join(current, entry.name), name + "/");
      else if (entry.isFile()) {
        if (!safeFile(name)) throw new Error(`Unsupported project file: ${name}`);
        const info = await lstat(path.join(current, entry.name));
        if (info.size > 12 * 1024 * 1024) throw new Error(`Project source is too large: ${name}`);
        files[name] = await readFile(path.join(current, entry.name), "utf8");
      } else throw new Error(`Special files are not allowed: ${name}`);
    }
  }
  for (const directory of sourceDirectories) {
    const full = path.join(/*turbopackIgnore: true*/ workspace, directory), info = await lstat(/*turbopackIgnore: true*/ full).catch(() => null);
    if (!info) continue;
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Invalid source directory: ${directory}`);
    await walk(full, directory + "/");
  }
  for (const name of ["package.json", "README.md"]) {
    const full = path.join(/*turbopackIgnore: true*/ workspace, name), info = await lstat(/*turbopackIgnore: true*/ full).catch(() => null);
    if (info) { if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Invalid source file: ${name}`); files[name] = await readFile(/*turbopackIgnore: true*/ full, "utf8"); }
  }
  return validateProjectFiles(files);
}
export function validateProjectFiles(files: unknown) {
  const validated = validateFiles(files);
  if (!/<html[\s>]/i.test(validated["frontend/index.html"]) || !/<body[\s>]/i.test(validated["frontend/index.html"])) throw new Error("frontend/index.html must contain html and body elements");
  for (const secret of configuredProtectedValues()) if (Object.values(validated).some(value => value.includes(secret.value))) throw new Error(`Generated source contains protected value ${secret.name}`);
  return validated;
}
export async function writeProjectFiles(tenantId: string, id: string, input: ProjectFiles) {
  const files = validateProjectFiles(input), workspace = workspacePath(tenantId, id);
  const stage = path.join(workspace, `.source-${randomUUID()}`);
  await mkdir(stage, { recursive: true });
  try {
    for (const [name, content] of Object.entries(files)) { const target = path.join(stage, name); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, content); }
    for (const name of [...sourceDirectories, "package.json", "README.md"]) {
      await rm(path.join(/*turbopackIgnore: true*/ workspace, name), { recursive: true, force: true });
      if (await lstat(path.join(stage, name)).catch(() => null)) await rename(path.join(stage, name), path.join(/*turbopackIgnore: true*/ workspace, name));
    }
  } finally { await rm(stage, { recursive: true, force: true }); }
}
export async function snapshotProject(tenantId: string, id: string, slug: string, revision: number, files?: ProjectFiles) {
  if (!/^[a-z0-9_-]+$/.test(slug) || !Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid project version");
  const source = validateProjectFiles(files ?? await readProjectFiles(tenantId, id));
  const directory = path.join(config.publishedRoot(), slug, String(revision)); await mkdir(directory, { recursive: true });
  const artifactPath = path.join(directory, "project.json");
  await writeFile(artifactPath, JSON.stringify({ format: "isolated-node-sqlite-v1", files: source }));
  return { artifactPath, sha256: sourceHash(source) };
}
export async function readProjectArtifact(artifactPath: string): Promise<ProjectFiles> {
  if (!path.resolve(artifactPath).startsWith(config.publishedRoot() + path.sep)) throw new Error("Invalid source artifact path");
  const text = await readFile(artifactPath, "utf8");
  if (artifactPath.endsWith(".html")) return legacyProjectFiles(text);
  const value = JSON.parse(text);
  if (value.format !== "isolated-node-sqlite-v1") throw new Error("Unknown project artifact format");
  return validateProjectFiles(value.files);
}
export function legacyDatabasePath(tenantId: string, id: string) { workspacePath(tenantId, id); return path.join(config.projectDataRoot(), tenantId, id, "school.sqlite"); }
