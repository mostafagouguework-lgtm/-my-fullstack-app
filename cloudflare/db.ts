export interface D1Result<T> { results?: T[]; success: boolean; meta?: { changes?: number; last_row_id?: number }; }
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}
export interface D1Database {
  prepare(query: string): D1Statement;
  batch<T = unknown>(statements: D1Statement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface ProjectRow {
  id: string;
  user_id: string;
  slug: string;
  production_deployment_id: string | null;
  data_json: string;
  created_at: string;
  updated_at: string;
}
export interface DeploymentRow {
  id: string;
  project_id: string;
  user_id: string;
  version: number;
  status: string;
  created_at: string;
  data_json: string;
}
export interface DeploymentFileRow {
  id: string;
  deployment_id: string;
  project_id: string;
  user_id: string;
  object_key: string;
  file_path: string;
  size: number;
  data_json: string;
}

export function parseJson<T>(raw: string, fallback: T): T {
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export async function findProjectBySlug(db: D1Database, slug: string): Promise<ProjectRow | null> {
  return db.prepare(
    "SELECT id, user_id, slug, production_deployment_id, data_json, created_at, updated_at FROM projects WHERE slug = ? COLLATE NOCASE LIMIT 1"
  ).bind(slug).first<ProjectRow>();
}

export async function findDeploymentById(db: D1Database, projectId: string, deploymentId: string): Promise<DeploymentRow | null> {
  return db.prepare(
    "SELECT id, project_id, user_id, version, status, created_at, data_json FROM deployments WHERE id = ? AND project_id = ? LIMIT 1"
  ).bind(deploymentId, projectId).first<DeploymentRow>();
}

export async function findDeploymentByVersion(db: D1Database, projectId: string, version: number): Promise<DeploymentRow | null> {
  return db.prepare(
    "SELECT id, project_id, user_id, version, status, created_at, data_json FROM deployments WHERE project_id = ? AND version = ? LIMIT 1"
  ).bind(projectId, version).first<DeploymentRow>();
}

export async function findDeploymentFile(db: D1Database, deploymentId: string, filePath: string): Promise<DeploymentFileRow | null> {
  return db.prepare(
    "SELECT id, deployment_id, project_id, user_id, object_key, file_path, size, data_json FROM deployment_files WHERE deployment_id = ? AND file_path = ? LIMIT 1"
  ).bind(deploymentId, filePath).first<DeploymentFileRow>();
}

export async function getPublishedDeployment(db: D1Database, project: ProjectRow): Promise<DeploymentRow | null> {
  if (!project.production_deployment_id) return null;
  const deployment = await findDeploymentById(db, project.id, project.production_deployment_id);
  return deployment?.status === "published" ? deployment : null;
}
